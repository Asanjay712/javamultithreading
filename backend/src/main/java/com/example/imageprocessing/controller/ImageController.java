package com.example.imageprocessing.controller;

import com.example.imageprocessing.repository.ImageRecordRepository;
import com.example.imageprocessing.service.ImageProcessingService;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

import java.io.*;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;

/**
 * REST controller for image upload, processing, streaming download, and chunked upload.
 *
 * <p>Large-file safety:
 * <ul>
 *   <li>{@code /process}      — streams input via {@code getInputStream()}, never {@code getBytes()}.</li>
 *   <li>{@code /download/{id}} — streams the on-disk result in 64 KB chunks; never loads it to heap.</li>
 *   <li>{@code /upload-chunk} — reassembles 1 GB+ files from small chunks on disk before processing.</li>
 *   <li>{@code /process-async} — returns immediately with a job ID; client polls {@code /status/{id}}.</li>
 * </ul>
 */
@Slf4j
@RestController
@RequestMapping("/api/images")
@CrossOrigin(origins = "*")
public class ImageController {

    @Autowired
    private ImageProcessingService service;

    @Autowired(required = false)
    private ImageRecordRepository repository;

    @Autowired
    private ExecutorService batchExecutorService;

    @Value("${storage.processed-dir:./processed-images}")
    private String processedDir;

    /** Temporary directory for chunk reassembly. */
    private static final String CHUNK_TMP_DIR = "./chunk-tmp";

    // ─── Single-image processing ───────────────────────────────────────────────

    /**
     * Process a single image synchronously.
     * Reads input via stream — works for files of any size (the multipart limit is 2 GB).
     */
    @PostMapping("/process")
    public ResponseEntity<?> processImage(
            @RequestParam("file")                          MultipartFile file,
            @RequestParam(value = "filters", required = false) String filters,
            @RequestParam(value = "filter",  required = false) String filterLegacy,
            @RequestParam(value = "mode",    defaultValue = "PARALLEL") String mode,
            @RequestParam(value = "threads", defaultValue = "4") int threads) {

        if (file == null || file.isEmpty())
            return ResponseEntity.badRequest().body("File is empty");

        String pipeline = resolvePipeline(filters, filterLegacy);
        try {
            // ✅ getInputStream() — no full byte[] copy into heap
            Map<String, Object> result = service.processImage(
                    file.getInputStream(),
                    file.getOriginalFilename(),
                    file.getContentType(),
                    pipeline, mode, threads);
            return ResponseEntity.ok(result);
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        } catch (Exception e) {
            log.error("Error processing image {}: ", file.getOriginalFilename(), e);
            return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR)
                    .body("Image processing failed: " + e.getMessage());
        }
    }

    // ─── Async single-image ────────────────────────────────────────────────────

    /**
     * Submit a single image for async processing.
     * Returns immediately with a {@code recordId} that the client can poll via
     * {@code GET /api/images/status/{id}}.
     */
    @PostMapping("/process-async")
    public ResponseEntity<?> processImageAsync(
            @RequestParam("file")                          MultipartFile file,
            @RequestParam(value = "filters", required = false) String filters,
            @RequestParam(value = "filter",  required = false) String filterLegacy,
            @RequestParam(value = "mode",    defaultValue = "PARALLEL") String mode,
            @RequestParam(value = "threads", defaultValue = "4") int threads) {

        if (file == null || file.isEmpty())
            return ResponseEntity.badRequest().body("File is empty");

        String pipeline = resolvePipeline(filters, filterLegacy);
        try {
            // Read bytes (Spring may have already spooled to disk via file-size-threshold)
            byte[] bytes = file.getBytes();
            // Fire-and-forget: submit async job; client polls /status/{id} for the result
            service.processImageAsync(
                    new ByteArrayInputStream(bytes),
                    file.getOriginalFilename(),
                    file.getContentType(),
                    pipeline, mode, threads);

            Map<String, Object> response = new HashMap<>();
            response.put("status",  "PROCESSING");
            response.put("message", "Image submitted for async processing. Poll /status/{id} for result.");
            return ResponseEntity.accepted().body(response);
        } catch (Exception e) {
            log.error("Failed to submit async job: ", e);
            return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR)
                    .body("Failed to submit job: " + e.getMessage());
        }
    }

    // ─── Batch processing ─────────────────────────────────────────────────────

    /**
     * Batch-process multiple images through the same filter pipeline.
     * Each file is processed on the shared thread pool; reads are streamed, never buffered.
     */
    @PostMapping("/process-batch")
    public ResponseEntity<?> processBatch(
            @RequestParam("files")                         MultipartFile[] files,
            @RequestParam(value = "filters", required = false) String filters,
            @RequestParam(value = "filter",  required = false) String filterLegacy,
            @RequestParam(value = "mode",    defaultValue = "PARALLEL") String mode,
            @RequestParam(value = "threads", defaultValue = "4") int threads) {

        if (files == null || files.length == 0)
            return ResponseEntity.badRequest().body("No files provided");

        String pipeline  = resolvePipeline(filters, filterLegacy);
        long   startTime = System.nanoTime();

        List<Future<Map<String, Object>>> futures = new ArrayList<>();
        for (MultipartFile file : files) {
            if (!file.isEmpty()) {
                final String p = pipeline;
                futures.add(batchExecutorService.submit(() -> {
                    // Each task reads from its own stream — no shared state
                    return service.processImage(
                            file.getInputStream(),
                            file.getOriginalFilename(),
                            file.getContentType(),
                            p, mode, threads);
                }));
            }
        }

        List<Map<String, Object>> results = new ArrayList<>();
        for (Future<Map<String, Object>> f : futures) {
            try { results.add(f.get(10, TimeUnit.MINUTES)); }
            catch (TimeoutException e) {
                log.error("Batch task timed out");
                results.add(Map.of("error", "timeout"));
            }
            catch (InterruptedException | ExecutionException e) {
                log.error("Batch subtask failed: ", e);
                results.add(Map.of("error", e.getMessage()));
            }
        }

        long batchTimeMs = (System.nanoTime() - startTime) / 1_000_000;
        return ResponseEntity.ok(Map.of(
                "batchTimeMs", batchTimeMs,
                "fileCount",   results.size(),
                "results",     results));
    }

    // ─── Chunked upload (for 1 GB+ files) ────────────────────────────────────

    /**
     * Receive one chunk of a large upload.
     *
     * <p>The client splits the file into chunks and POSTs each one with:
     * <ul>
     *   <li>{@code uploadId}    — a UUID identifying the upload session</li>
     *   <li>{@code chunkIndex}  — 0-based index of this chunk</li>
     *   <li>{@code totalChunks} — total number of chunks</li>
     *   <li>{@code chunk}       — the raw chunk bytes</li>
     * </ul>
     * When the final chunk arrives the reassembled file is processed and the result is returned.
     */
    @PostMapping("/upload-chunk")
    public ResponseEntity<?> uploadChunk(
            @RequestParam("chunk")       MultipartFile chunk,
            @RequestParam("uploadId")    String uploadId,
            @RequestParam("chunkIndex")  int    chunkIndex,
            @RequestParam("totalChunks") int    totalChunks,
            @RequestParam(value = "fileName",   defaultValue = "upload") String fileName,
            @RequestParam(value = "filters",    required = false) String filters,
            @RequestParam(value = "filter",     required = false) String filterLegacy,
            @RequestParam(value = "mode",       defaultValue = "PARALLEL") String mode,
            @RequestParam(value = "threads",    defaultValue = "4") int threads,
            @RequestParam(value = "contentType",defaultValue = "image/png") String contentType) {

        // Sanitize uploadId — only allow alphanumeric + hyphens
        if (!uploadId.matches("[a-zA-Z0-9\\-]{1,64}")) {
            return ResponseEntity.badRequest().body("Invalid uploadId");
        }
        if (chunkIndex < 0 || totalChunks < 1 || chunkIndex >= totalChunks) {
            return ResponseEntity.badRequest().body("Invalid chunk parameters");
        }

        try {
            Path tmpDir   = Paths.get(CHUNK_TMP_DIR, uploadId);
            Files.createDirectories(tmpDir);

            // Write this chunk to disk atomically
            Path chunkFile = tmpDir.resolve(String.format("chunk_%05d", chunkIndex));
            try (OutputStream out = new BufferedOutputStream(
                    Files.newOutputStream(chunkFile, StandardOpenOption.CREATE, StandardOpenOption.TRUNCATE_EXISTING))) {
                chunk.getInputStream().transferTo(out);
            }

            // If not the last chunk, acknowledge and wait for more
            if (chunkIndex < totalChunks - 1) {
                return ResponseEntity.ok(Map.of(
                        "status",     "chunk_received",
                        "chunkIndex", chunkIndex,
                        "received",   chunkIndex + 1,
                        "total",      totalChunks));
            }

            // ── All chunks received — reassemble ──────────────────────────────
            // Sort chunk files by index and stream them into the processor
            List<Path> chunkFiles = new ArrayList<>();
            for (int i = 0; i < totalChunks; i++) {
                Path cf = tmpDir.resolve(String.format("chunk_%05d", i));
                if (!Files.exists(cf)) {
                    return ResponseEntity.status(HttpStatus.CONFLICT)
                            .body("Missing chunk " + i + " — please retry the upload");
                }
                chunkFiles.add(cf);
            }

            // Stream-reassemble: concatenate chunk streams without a full in-memory buffer
            String pipeline = resolvePipeline(filters, filterLegacy);
            Map<String, Object> result;
            try (InputStream assembled = assembleChunks(chunkFiles)) {
                result = service.processImage(
                        assembled, fileName, contentType, pipeline, mode, threads);
            }

            // Clean up temp chunks
            for (Path cf : chunkFiles) { try { Files.deleteIfExists(cf); } catch (Exception ignored) {} }
            try { Files.deleteIfExists(tmpDir); } catch (Exception ignored) {}

            result.put("status", "completed");
            return ResponseEntity.ok(result);

        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        } catch (Exception e) {
            log.error("Chunk upload failed for uploadId={}: ", uploadId, e);
            return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR)
                    .body("Chunk upload failed: " + e.getMessage());
        }
    }

    // ─── Streaming download ───────────────────────────────────────────────────

    /**
     * Stream a processed image file from disk in 64 KB chunks.
     * Never loads the full image into heap — safe for files of any size.
     */
    @GetMapping("/download/{id}")
    public ResponseEntity<StreamingResponseBody> downloadProcessedImage(@PathVariable Long id) {
        return service.resolveProcessedFile(id)
                .map(file -> buildStreamResponse(file, id))
                .orElseGet(() -> ResponseEntity.notFound().<StreamingResponseBody>build());
    }

    /**
     * Fallback download by filename (when no DB record exists — e.g. test runs).
     */
    @GetMapping("/file/{fileName}")
    public ResponseEntity<StreamingResponseBody> downloadProcessedImageByName(
            @PathVariable String fileName) {
        // Reject path traversal attempts
        if (fileName.contains("..") || fileName.contains("/") || fileName.contains("\\")) {
            return ResponseEntity.badRequest().build();
        }
        return service.resolveProcessedFileByName(fileName)
                .map(file -> buildStreamResponse(file, null))
                .orElseGet(() -> ResponseEntity.notFound().<StreamingResponseBody>build());
    }

    // ─── Status polling ───────────────────────────────────────────────────────

    /**
     * Poll the processing status of a given record.
     * Returns {@code status: PENDING | PROCESSING | COMPLETED | FAILED}.
     */
    @GetMapping("/status/{id}")
    public ResponseEntity<?> getStatus(@PathVariable Long id) {
        if (repository == null) return ResponseEntity.ok(Map.of("status", "UNKNOWN"));
        return repository.findById(id)
                .map(r -> {
                    Map<String, Object> m = new HashMap<>();
                    m.put("id",            r.getId());
                    m.put("name",          r.getName());
                    m.put("status",        r.getStatus());
                    m.put("processingTimeMs", r.getProcessingTimeMs());
                    if ("COMPLETED".equals(r.getStatus())) {
                        m.put("downloadUrl", "/api/images/download/" + r.getId());
                    }
                    return ResponseEntity.ok(m);
                })
                .orElse(ResponseEntity.notFound().build());
    }

    // ─── History ──────────────────────────────────────────────────────────────

    @GetMapping("/history")
    public ResponseEntity<?> getHistory() {
        try {
            return ResponseEntity.ok(service.getHistory());
        } catch (Exception e) {
            log.error("Failed to get history: ", e);
            return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR)
                    .body("Could not retrieve history: " + e.getMessage());
        }
    }

    // ─── Helpers ──────────────────────────────────────────────────────────────

    private String resolvePipeline(String filters, String filterLegacy) {
        if (filters != null && !filters.isBlank()) return filters;
        if (filterLegacy != null && !filterLegacy.isBlank()) return filterLegacy;
        return "blur";
    }

    /**
     * Build a streaming response that reads the file in 64 KB blocks.
     * Content-Disposition is set to inline so the browser renders it as an image.
     */
    private ResponseEntity<StreamingResponseBody> buildStreamResponse(File file, Long id) {
        String mime = detectMime(file.getName());
        StreamingResponseBody body = outputStream -> {
            try (InputStream in = new BufferedInputStream(new FileInputStream(file), 65536)) {
                byte[] buf = new byte[65536];
                int    n;
                while ((n = in.read(buf)) != -1) {
                    outputStream.write(buf, 0, n);
                }
            }
        };
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType(mime))
                .header(HttpHeaders.CONTENT_DISPOSITION,
                        "inline; filename=\"" + file.getName() + "\"")
                .header(HttpHeaders.CONTENT_LENGTH, String.valueOf(file.length()))
                .header(HttpHeaders.CACHE_CONTROL, "max-age=3600")
                .body(body);
    }

    /** Concatenate multiple chunk files into a single InputStream without buffering all of them. */
    private static InputStream assembleChunks(List<Path> chunks) throws IOException {
        List<InputStream> streams = new ArrayList<>();
        for (Path p : chunks) {
            streams.add(new BufferedInputStream(Files.newInputStream(p), 65536));
        }
        return new SequenceInputStream(Collections.enumeration(streams));
    }

    private static String detectMime(String fileName) {
        String lower = fileName.toLowerCase();
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".gif"))  return "image/gif";
        if (lower.endsWith(".webp")) return "image/webp";
        return "image/png";
    }
}
