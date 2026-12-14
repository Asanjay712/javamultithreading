package com.example.imageprocessing.benchmark;

import com.example.imageprocessing.util.ImageFilters;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.awt.image.BufferedImage;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.*;

import static org.junit.jupiter.api.Assertions.*;

public class PerformanceBenchmarkTest {

    private BufferedImage generateTestImage(int width, int height) {
        BufferedImage img = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        for (int y = 0; y < height; y++) {
            for (int x = 0; x < width; x++) {
                int r = (x * 255) / width;
                int g = (y * 255) / height;
                int b = ((x + y) * 255) / (width + height);
                img.setRGB(x, y, (r << 16) | (g << 8) | b);
            }
        }
        return img;
    }

    @Test
    @DisplayName("Verify ForkJoinPool Work-Stealing Speedup on High-Res Image (Sequential vs Parallel)")
    void testSequentialVsParallelSpeedup() {
        int width = 2560;
        int height = 1440; // 2.5K image
        BufferedImage testImage = generateTestImage(width, height);
        List<String> pipeline = List.of("blur", "sharpen", "edge");

        ForkJoinPool pool = new ForkJoinPool(Runtime.getRuntime().availableProcessors());

        // Warm up JIT
        ImageFilters.applyPipeline(testImage, List.of("blur"), pool);
        ImageFilters.applyPipeline(testImage, List.of("blur"), (ForkJoinPool) null);

        // 1. Sequential Run (1 Thread)
        long seqStart = System.nanoTime();
        BufferedImage seqResult = ImageFilters.applyPipeline(testImage, pipeline, (ForkJoinPool) null);
        long seqDurationMs = (System.nanoTime() - seqStart) / 1_000_000;

        // 2. Parallel Run (ForkJoinPool)
        long parStart = System.nanoTime();
        BufferedImage parResult = ImageFilters.applyPipeline(testImage, pipeline, pool);
        long parDurationMs = (System.nanoTime() - parStart) / 1_000_000;

        pool.shutdown();

        assertNotNull(seqResult);
        assertNotNull(parResult);
        assertEquals(width, parResult.getWidth());
        assertEquals(height, parResult.getHeight());

        double speedup = (double) seqDurationMs / Math.max(1, parDurationMs);

        System.out.println("\n=======================================================");
        System.out.println("📊 BENCHMARK TEST 1: SEQUENTIAL VS PARALLEL SPEEDUP");
        System.out.println("=======================================================");
        System.out.println("Image Resolution: " + width + " x " + height + " (2.5K QHD)");
        System.out.println("Pipeline: " + String.join(" -> ", pipeline));
        System.out.println("Available CPU Cores: " + Runtime.getRuntime().availableProcessors());
        System.out.println("Sequential Time (1 Thread) : " + seqDurationMs + " ms");
        System.out.println("Parallel Time (ForkJoinPool): " + parDurationMs + " ms");
        System.out.printf("🚀 Measured Speedup Multiplier: %.2fx Faster\n", speedup);
        System.out.println("=======================================================\n");

        assertTrue(parDurationMs < seqDurationMs, "Parallel execution should be faster than sequential execution");
    }

    @Test
    @DisplayName("Verify Concurrent Batch Dispatcher (ExecutorService)")
    void testConcurrentBatchExecution() throws InterruptedException, ExecutionException {
        int fileCount = 10;
        int width = 1280;
        int height = 720;
        List<BufferedImage> images = new ArrayList<>();
        for (int i = 0; i < fileCount; i++) {
            images.add(generateTestImage(width, height));
        }

        int cores = Runtime.getRuntime().availableProcessors();
        ExecutorService batchPool = Executors.newFixedThreadPool(cores);
        ForkJoinPool filterPool = new ForkJoinPool(cores);

        // 1. Serial Batch Execution
        long serialStart = System.nanoTime();
        for (BufferedImage img : images) {
            ImageFilters.applyPipeline(img, List.of("blur", "sharpen"), (ForkJoinPool) null);
        }
        long serialTimeMs = (System.nanoTime() - serialStart) / 1_000_000;

        // 2. Concurrent Batch Execution using ExecutorService + ForkJoinPool
        long batchStart = System.nanoTime();
        List<Future<BufferedImage>> futures = new ArrayList<>();
        for (BufferedImage img : images) {
            futures.add(batchPool.submit(() -> ImageFilters.applyPipeline(img, List.of("blur", "sharpen"), filterPool)));
        }

        for (Future<BufferedImage> f : futures) {
            BufferedImage res = f.get();
            assertNotNull(res);
            assertEquals(width, res.getWidth());
        }
        long batchTimeMs = (System.nanoTime() - batchStart) / 1_000_000;

        batchPool.shutdown();
        filterPool.shutdown();

        double batchSpeedup = (double) serialTimeMs / Math.max(1, batchTimeMs);

        System.out.println("\n=======================================================");
        System.out.println("📊 BENCHMARK TEST 2: BATCH PIPELINE CONCURRENCY");
        System.out.println("=======================================================");
        System.out.println("Total Images in Batch: " + fileCount + " HD Images (720p)");
        System.out.println("Pipeline: Blur -> Sharpen");
        System.out.println("Serial Batch Time    : " + serialTimeMs + " ms");
        System.out.println("Concurrent Batch Time: " + batchTimeMs + " ms");
        System.out.printf("🚀 Measured Batch Speedup Multiplier: %.2fx Faster\n", batchSpeedup);
        System.out.println("=======================================================\n");

        assertTrue(batchTimeMs < serialTimeMs, "Concurrent batch execution should be faster than serial batch execution");
    }
}
