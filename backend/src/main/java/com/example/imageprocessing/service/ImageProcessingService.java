package com.example.imageprocessing.service;

import com.example.imageprocessing.model.ImageRecord;
import com.example.imageprocessing.repository.ImageRecordRepository;
import com.example.imageprocessing.util.ImageFilters;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.time.LocalDateTime;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

@Slf4j
@Service
public class ImageProcessingService {

    @Autowired(required = false)
    private ImageRecordRepository repository;

    public Map<String, Object> processImage(byte[] fileBytes, String name, String contentType, 
                                            String filterType, String mode, int threadCount) throws Exception {
        
        long startTime = System.nanoTime();

        // Convert byte array to BufferedImage
        ByteArrayInputStream bais = new ByteArrayInputStream(fileBytes);
        BufferedImage srcImage = ImageIO.read(bais);
        if (srcImage == null) {
            throw new IllegalArgumentException("Invalid image file: " + name);
        }

        boolean parallel = "PARALLEL".equalsIgnoreCase(mode);
        
        // Apply the filter using our multithreaded util
        BufferedImage processedImage = ImageFilters.applyFilter(srcImage, filterType, parallel, threadCount);

        // Determine image output format (png or jpg)
        String format = "png";
        if (contentType != null && (contentType.contains("jpeg") || contentType.contains("jpg"))) {
            format = "jpg";
        }

        // Convert processed BufferedImage back to byte array
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        ImageIO.write(processedImage, format, baos);
        byte[] processedBytes = baos.toByteArray();

        long endTime = System.nanoTime();
        long durationMs = (endTime - startTime) / 1_000_000;

        // Base64 encode the processed image for easy display in React
        String base64Image = Base64.getEncoder().encodeToString(processedBytes);
        String mimeType = contentType != null ? contentType : "image/" + format;
        String dataUrl = "data:" + mimeType + ";base64," + base64Image;

        // Create record
        ImageRecord record = new ImageRecord();
        record.setName(name);
        record.setContentType(mimeType);
        record.setSize((long) fileBytes.length);
        record.setProcessingTimeMs(durationMs);
        record.setFilterApplied(filterType.toUpperCase());
        record.setThreadCount(parallel ? threadCount : 1);
        record.setConcurrencyMode(mode.toUpperCase());
        record.setOriginalData(fileBytes);
        record.setProcessedData(processedBytes);
        record.setCreatedAt(LocalDateTime.now());

        // Save to Database with fallback if offline
        boolean savedToDb = false;
        if (repository != null) {
            try {
                repository.save(record);
                savedToDb = true;
            } catch (Exception e) {
                log.warn("Failed to persist image record to database (offline or unconfigured Postgres): {}", e.getMessage());
            }
        }

        // Return statistics and image data
        Map<String, Object> result = new HashMap<>();
        result.put("name", name);
        result.put("filter", filterType.toUpperCase());
        result.put("mode", mode.toUpperCase());
        result.put("threads", parallel ? threadCount : 1);
        result.put("processingTimeMs", durationMs);
        result.put("originalSize", fileBytes.length);
        result.put("processedSize", processedBytes.length);
        result.put("processedImage", dataUrl);
        result.put("savedToDb", savedToDb);
        result.put("width", srcImage.getWidth());
        result.put("height", srcImage.getHeight());

        return result;
    }

    public List<Map<String, Object>> getHistory() {
        if (repository == null) {
            return List.of();
        }
        try {
            return repository.findAll().stream().map(record -> {
                Map<String, Object> map = new HashMap<>();
                map.put("id", record.getId());
                map.put("name", record.getName());
                map.put("contentType", record.getContentType());
                map.put("size", record.getSize());
                map.put("processingTimeMs", record.getProcessingTimeMs());
                map.put("filterApplied", record.getFilterApplied());
                map.put("threadCount", record.getThreadCount());
                map.put("concurrencyMode", record.getConcurrencyMode());
                map.put("createdAt", record.getCreatedAt());
                
                // Exclude full data arrays for history listing to keep it light
                return map;
            }).collect(Collectors.toList());
        } catch (Exception e) {
            log.warn("Failed to query history from database: {}", e.getMessage());
            return List.of();
        }
    }
}
