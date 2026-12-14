package com.example.imageprocessing.service;

import com.example.imageprocessing.model.ImageRecord;
import com.example.imageprocessing.repository.ImageRecordRepository;
import com.example.imageprocessing.util.ImageFilters;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Async;
import org.springframework.stereotype.Service;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.*;
import java.nio.file.*;
import java.time.LocalDateTime;
import java.util.*;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ForkJoinPool;
import java.util.stream.Collectors;

/**
 * Core image-processing service.
 *
 * <p>Large-file safety measures:
 * <ul>
 *   <li>Reads input via {@link InputStream} — avoids keeping a second byte[] copy in RAM.</li>
 *   <li>Writes output directly to a file on disk — no {@link java.io.ByteArrayOutputStream} in
 *       memory for the result.</li>
 *   <li>Returns a server-side file path / download URL instead of a Base64 data URL —
 *       keeps the JSON response tiny regardless of image size.</li>
 *   <li>Raw bytes are never stored in the database; only metadata + file path are saved.</li>
 * </ul>
 */
@Slf4j
@Service
public class ImageProcessingService {

    @Autowired(required = false)
    private ImageRecordRepository repository;

    /** Shared ForkJoinPool injected from ExecutorConfig. */
    @Autowired
    private ForkJoinPool imageFilterPool;

    /** Root directory for processed output files. Created on startup if absent. */
    @Value("${storage.processed-dir:./processed-images}")
    private String processedDir;

    // ─── Single-image processing ───────────────────────────────────────────────

    /**
     * Process one image synchronously.
     *
     * @param inputStream  raw image bytes — read lazily, not buffered into byte[]
     * @param name         original filename
     * @param contentType  MIME type
     * @param filtersParam comma-separated filter pipeline (e.g. "sharpen,cool")
     * @param mode         "PARALLEL" | "SEQUENTIAL"
     * @param threadCount  thread count hint (used only for legacy sequential fallback)
     * @return result map consumed by the controller
     */
    public Map<String, Object> processImage(
            InputStream inputStream,
            String name,
            String contentType,
            String filtersParam,
            String mode,
            int threadCount) throws Exception {

        long startTime = System.nanoTime();

        // ── Parse filter pipeline ──────────────────────────────────────────────
        List<String> filters = Arrays.stream(filtersParam.split(","))
                .map(s -> s.trim())
                .filter(s -> !s.isBlank())
                .collect(Collectors.toList());
        if (filters.isEmpty()) filters = List.of("blur");

        // ── Decode image — stream directly, no byte[] copy ────────────────────
        BufferedImage srcImage = ImageIO.read(inputStream);
        if (srcImage == null) {
            throw new IllegalArgumentException("Invalid or unreadable image file: " + name);
        }

        boolean parallel = "PARALLEL".equalsIgnoreCase(mode);

        // ── Apply filter pipeline using shared ForkJoinPool ───────────────────
        BufferedImage processedImage = parallel
                ? ImageFilters.applyPipeline(srcImage, filters, imageFilterPool)
                : ImageFilters.applyPipeline(srcImage, filters, false, 1);

        // ── Write output to disk (no ByteArrayOutputStream) ───────────────────
        String format    = resolveFormat(contentType);
        Path   outputDir = ensureOutputDir();
        String fileName  = UUID.randomUUID() + "." + format;
        Path   outputPath = outputDir.resolve(fileName);

        try (OutputStream fos = new BufferedOutputStream(Files.newOutputStream(outputPath), 128 * 1024)) {
            ImageIO.write(processedImage, format, fos);
        }

        long durationMs = (System.nanoTime() - startTime) / 1_000_000;
        long outputSize = Files.size(outputPath);

        // ── Pipeline label for history ─────────────────────────────────────────
        String pipelineLabel = filters.stream()
                .map(s -> s.toUpperCase())
                .collect(Collectors.joining(" \u2192 "));

        // ── Persist metadata (no blobs) ────────────────────────────────────────
        Long recordId = null;
        if (repository != null) {
            try {
                ImageRecord record = new ImageRecord();
                record.setName(name);
                record.setContentType(contentType != null ? contentType : "image/" + format);
                record.setSize(outputSize);
                record.setProcessingTimeMs(durationMs);
                record.setFilterApplied(pipelineLabel);
                record.setThreadCount(parallel ? threadCount : 1);
                record.setConcurrencyMode(mode.toUpperCase());
                record.setProcessedFilePath(outputPath.toAbsolutePath().toString());
                record.setStatus("COMPLETED");
                record.setCreatedAt(LocalDateTime.now());
                record = repository.save(record);
                recordId = record.getId();
            } catch (Exception e) {
                log.warn("Failed to persist image record: {}", e.getMessage());
            }
        }

        // ── Build response — download URL replaces Base64 ─────────────────────
        Map<String, Object> result = new HashMap<>();
        result.put("name",             name);
        result.put("filters",          filters);
        result.put("pipeline",         pipelineLabel);
        result.put("mode",             mode.toUpperCase());
        result.put("threads",          parallel ? threadCount : 1);
        result.put("processingTimeMs", durationMs);
        result.put("originalSize",     srcImage.getWidth() * (long) srcImage.getHeight() * 4); // approx
        result.put("processedSize",    outputSize);
        result.put("width",            srcImage.getWidth());
        result.put("height",           srcImage.getHeight());
        result.put("recordId",         recordId);
        // Return a download URL; the frontend uses this as <img src="..."> — never Base64
        result.put("processedImage",   recordId != null
                ? "/api/images/download/" + recordId
                : "/api/images/file/" + fileName);
        result.put("outputFileName",   fileName);
        return result;
    }

    /**
     * Legacy byte[] overload — kept for backward-compat with batch controller path.
     * Wraps bytes in a stream and delegates to the main method.
     */
    public Map<String, Object> processImage(
            byte[] fileBytes,
            String name,
            String contentType,
            String filtersParam,
            String mode,
            int threadCount) throws Exception {

        return processImage(
                new ByteArrayInputStream(fileBytes),
                name, contentType, filtersParam, mode, threadCount);
    }

    // ─── Async single-image processing (for fire-and-forget large files) ──────

    /**
     * Process one image asynchronously.
     * Creates a PENDING record immediately so the caller can poll for status.
     *
     * @return CompletableFuture wrapping the record ID.
     */
    @Async("asyncImageExecutor")
    public CompletableFuture<Long> processImageAsync(
            InputStream inputStream,
            String name,
            String contentType,
            String filtersParam,
            String mode,
            int threadCount) {

        // Create a PENDING record so the client can poll status
        Long pendingId = null;
        if (repository != null) {
            try {
                ImageRecord pending = new ImageRecord();
                pending.setName(name);
                pending.setContentType(contentType);
                pending.setSize(0L);
                pending.setFilterApplied(filtersParam);
                pending.setStatus("PROCESSING");
                pending.setCreatedAt(LocalDateTime.now());
                pending = repository.save(pending);
                pendingId = pending.getId();
            } catch (Exception e) {
                log.warn("Could not create pending record: {}", e.getMessage());
            }
        }

        try {
            Map<String, Object> result = processImage(
                    inputStream, name, contentType, filtersParam, mode, threadCount);
            return CompletableFuture.completedFuture((Long) result.get("recordId"));
        } catch (Exception e) {
            log.error("Async processing failed for {}: {}", name, e.getMessage(), e);
            if (repository != null && pendingId != null) {
                try {
                    repository.findById(pendingId).ifPresent(r -> {
                        r.setStatus("FAILED");
                        repository.save(r);
                    });
                } catch (Exception ignored) { /* best-effort */ }
            }
            return CompletableFuture.completedFuture(null);
        }
    }

    // ─── File streaming for download endpoint ────────────────────────────────

    /**
     * Resolve the on-disk file for a given record ID.
     * Returns empty if the record or file is missing.
     */
    public Optional<File> resolveProcessedFile(Long recordId) {
        if (repository == null) return Optional.empty();
        return repository.findById(recordId)
                .map(r -> r.getProcessedFilePath())
                .filter(p -> p != null && !p.isBlank())
                .map(p -> new File(p))
                .filter(f -> f.exists());
    }

    /**
     * Resolve a processed file directly by filename (fallback when no DB record exists).
     */
    public Optional<File> resolveProcessedFileByName(String fileName) {
        try {
            Path p = ensureOutputDir().resolve(fileName).normalize();
            // Security: ensure path stays inside the output directory
            if (!p.startsWith(ensureOutputDir())) return Optional.empty();
            File f = p.toFile();
            return f.exists() ? Optional.of(f) : Optional.empty();
        } catch (Exception e) {
            return Optional.empty();
        }
    }

    // ─── History ──────────────────────────────────────────────────────────────

    public List<Map<String, Object>> getHistory() {
        if (repository == null) return List.of();
        try {
            return repository.findTop50ByOrderByCreatedAtDesc().stream().map(r -> {
                Map<String, Object> m = new HashMap<>();
                m.put("id",               r.getId());
                m.put("name",             r.getName());
                m.put("contentType",      r.getContentType());
                m.put("size",             r.getSize());
                m.put("processingTimeMs", r.getProcessingTimeMs());
                m.put("filterApplied",    r.getFilterApplied());
                m.put("threadCount",      r.getThreadCount());
                m.put("concurrencyMode",  r.getConcurrencyMode());
                m.put("createdAt",        r.getCreatedAt());
                m.put("status",           r.getStatus());
                return m;
            }).collect(Collectors.toList());
        } catch (Exception e) {
            log.warn("Failed to query history: {}", e.getMessage());
            return List.of();
        }
    }

    // ─── Helpers ──────────────────────────────────────────────────────────────

    private String resolveFormat(String contentType) {
        if (contentType != null && (contentType.contains("jpeg") || contentType.contains("jpg"))) {
            return "jpg";
        }
        return "png";
    }

    private Path ensureOutputDir() throws IOException {
        Path dir = Paths.get(processedDir).toAbsolutePath().normalize();
        Files.createDirectories(dir);
        return dir;
    }
}
