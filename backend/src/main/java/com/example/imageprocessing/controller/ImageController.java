package com.example.imageprocessing.controller;

import com.example.imageprocessing.service.ImageProcessingService;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.*;

@Slf4j
@RestController
@RequestMapping("/api/images")
@CrossOrigin(origins = "*") // Allow React frontend to connect
public class ImageController {

    @Autowired
    private ImageProcessingService service;

    // Process a single image
    @PostMapping("/process")
    public ResponseEntity<?> processImage(
            @RequestParam("file") MultipartFile file,
            @RequestParam("filter") String filter,
            @RequestParam(value = "mode", defaultValue = "PARALLEL") String mode,
            @RequestParam(value = "threads", defaultValue = "4") int threads) {
        
        try {
            if (file.isEmpty()) {
                return ResponseEntity.badRequest().body("File is empty");
            }
            
            byte[] bytes = file.getBytes();
            Map<String, Object> result = service.processImage(
                bytes, file.getOriginalFilename(), file.getContentType(), filter, mode, threads
            );
            return ResponseEntity.ok(result);
            
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        } catch (Exception e) {
            log.error("Error processing image: ", e);
            return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR)
                    .body("Image processing failed: " + e.getMessage());
        }
    }

    // Process multiple images concurrently in a single batch request
    @PostMapping("/process-batch")
    public ResponseEntity<?> processBatch(
            @RequestParam("files") MultipartFile[] files,
            @RequestParam("filter") String filter,
            @RequestParam(value = "mode", defaultValue = "PARALLEL") String mode,
            @RequestParam(value = "threads", defaultValue = "4") int threads) {

        if (files == null || files.length == 0) {
            return ResponseEntity.badRequest().body("No files provided");
        }

        long startTime = System.nanoTime();
        List<Map<String, Object>> results = new ArrayList<>();
        
        // Define a thread pool to process files concurrently
        // Note: For backend batch concurrency, we process each file in a separate thread
        int batchConcurrency = Math.min(files.length, Runtime.getRuntime().availableProcessors());
        ExecutorService batchExecutor = Executors.newFixedThreadPool(batchConcurrency);
        List<Future<Map<String, Object>>> futures = new ArrayList<>();

        for (MultipartFile file : files) {
            if (!file.isEmpty()) {
                Callable<Map<String, Object>> task = () -> {
                    byte[] bytes = file.getBytes();
                    // Each file task will run inside the service
                    // Here, we can choose to process the image sequentially or in parallel
                    // If mode is parallel, it will also use internal threads
                    return service.processImage(
                        bytes, file.getOriginalFilename(), file.getContentType(), filter, mode, threads
                    );
                };
                futures.add(batchExecutor.submit(task));
            }
        }

        // Await all image tasks
        for (Future<Map<String, Object>> future : futures) {
            try {
                results.add(future.get());
            } catch (InterruptedException | ExecutionException e) {
                log.error("Batch processing subtask failed: ", e);
            }
        }
        
        batchExecutor.shutdown();
        long endTime = System.nanoTime();
        long totalBatchTimeMs = (endTime - startTime) / 1_000_000;

        Map<String, Object> response = new HashMap<>();
        response.put("batchTimeMs", totalBatchTimeMs);
        response.put("fileCount", results.size());
        response.put("results", results);

        return ResponseEntity.ok(response);
    }

    // Retrieve historical runs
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
}
