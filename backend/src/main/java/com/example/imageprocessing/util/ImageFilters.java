package com.example.imageprocessing.util;

import java.awt.image.BufferedImage;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.*;

public class ImageFilters {

    // 5x5 Gaussian Blur Kernel
    private static final int[][] GAUSSIAN_KERNEL = {
        {1,  4,  6,  4, 1},
        {4, 16, 24, 16, 4},
        {6, 24, 36, 24, 6},
        {4, 16, 24, 16, 4},
        {1,  4,  6,  4, 1}
    };
    private static final int KERNEL_SUM = 256;
    private static final int KERNEL_RADIUS = 2;

    public static BufferedImage applyFilter(BufferedImage src, String filterType, boolean parallel, int threadCount) {
        int width = src.getWidth();
        int height = src.getHeight();
        
        // Extract original pixels into flat 1D array for high performance
        int[] srcPixels = src.getRGB(0, 0, width, height, null, 0, width);
        int[] destPixels = new int[width * height];

        if (parallel && threadCount > 1) {
            // Multithreaded execution
            ExecutorService executor = Executors.newFixedThreadPool(threadCount);
            List<Future<?>> futures = new ArrayList<>();
            
            // Calculate height of each slice
            int rowsPerThread = (int) Math.ceil((double) height / threadCount);
            
            for (int i = 0; i < threadCount; i++) {
                int startY = i * rowsPerThread;
                int endY = Math.min(startY + rowsPerThread, height);
                
                if (startY < height) {
                    Runnable task = new FilterRowSliceTask(
                        startY, endY, width, height, srcPixels, destPixels, filterType
                    );
                    futures.add(executor.submit(task));
                }
            }
            
            // Await completion of all slices
            for (Future<?> future : futures) {
                try {
                    future.get();
                } catch (InterruptedException | ExecutionException e) {
                    Thread.currentThread().interrupt();
                    throw new RuntimeException("Image processing interrupted", e);
                }
            }
            executor.shutdown();
        } else {
            // Sequential execution (single thread)
            Runnable task = new FilterRowSliceTask(
                0, height, width, height, srcPixels, destPixels, filterType
            );
            task.run();
        }

        // Reconstruct BufferedImage from processed pixels
        BufferedImage dest = new BufferedImage(width, height, BufferedImage.TYPE_INT_ARGB);
        dest.setRGB(0, 0, width, height, destPixels, 0, width);
        return dest;
    }

    private static class FilterRowSliceTask implements Runnable {
        private final int startY;
        private final int endY;
        private final int width;
        private final int height;
        private final int[] srcPixels;
        private final int[] destPixels;
        private final String filterType;

        public FilterRowSliceTask(int startY, int endY, int width, int height, 
                                  int[] srcPixels, int[] destPixels, String filterType) {
            this.startY = startY;
            this.endY = endY;
            this.width = width;
            this.height = height;
            this.srcPixels = srcPixels;
            this.destPixels = destPixels;
            this.filterType = filterType.toLowerCase();
        }

        @Override
        public void run() {
            switch (filterType) {
                case "grayscale":
                    applyGrayscale();
                    break;
                case "sepia":
                    applySepia();
                    break;
                case "invert":
                    applyInvert();
                    break;
                case "vignette":
                    applyVignette();
                    break;
                case "blur":
                    applyGaussianBlur();
                    break;
                default:
                    // Pass-through copy
                    System.arraycopy(srcPixels, startY * width, destPixels, startY * width, (endY - startY) * width);
                    break;
            }
        }

        private void applyGrayscale() {
            for (int y = startY; y < endY; y++) {
                int rowOffset = y * width;
                for (int x = 0; x < width; x++) {
                    int idx = rowOffset + x;
                    int rgb = srcPixels[idx];
                    
                    int a = (rgb >> 24) & 0xFF;
                    int r = (rgb >> 16) & 0xFF;
                    int g = (rgb >> 8) & 0xFF;
                    int b = rgb & 0xFF;
                    
                    // Standard luminance weights
                    int gray = (int) (0.299 * r + 0.587 * g + 0.114 * b);
                    destPixels[idx] = (a << 24) | (gray << 16) | (gray << 8) | gray;
                }
            }
        }

        private void applySepia() {
            for (int y = startY; y < endY; y++) {
                int rowOffset = y * width;
                for (int x = 0; x < width; x++) {
                    int idx = rowOffset + x;
                    int rgb = srcPixels[idx];
                    
                    int a = (rgb >> 24) & 0xFF;
                    int r = (rgb >> 16) & 0xFF;
                    int g = (rgb >> 8) & 0xFF;
                    int b = rgb & 0xFF;
                    
                    int tr = (int) (0.393 * r + 0.769 * g + 0.189 * b);
                    int tg = (int) (0.349 * r + 0.686 * g + 0.168 * b);
                    int tb = (int) (0.272 * r + 0.534 * g + 0.131 * b);
                    
                    tr = Math.min(255, tr);
                    tg = Math.min(255, tg);
                    tb = Math.min(255, tb);
                    
                    destPixels[idx] = (a << 24) | (tr << 16) | (tg << 8) | tb;
                }
            }
        }

        private void applyInvert() {
            for (int y = startY; y < endY; y++) {
                int rowOffset = y * width;
                for (int x = 0; x < width; x++) {
                    int idx = rowOffset + x;
                    int rgb = srcPixels[idx];
                    
                    int a = (rgb >> 24) & 0xFF;
                    int r = (rgb >> 16) & 0xFF;
                    int g = (rgb >> 8) & 0xFF;
                    int b = rgb & 0xFF;
                    
                    destPixels[idx] = (a << 24) | ((255 - r) << 16) | ((255 - g) << 8) | (255 - b);
                }
            }
        }

        private void applyVignette() {
            double cx = width / 2.0;
            double cy = height / 2.0;
            double maxDistance = Math.sqrt(cx * cx + cy * cy);
            
            for (int y = startY; y < endY; y++) {
                int rowOffset = y * width;
                double dy = y - cy;
                for (int x = 0; x < width; x++) {
                    int idx = rowOffset + x;
                    int rgb = srcPixels[idx];
                    
                    int a = (rgb >> 24) & 0xFF;
                    int r = (rgb >> 16) & 0xFF;
                    int g = (rgb >> 8) & 0xFF;
                    int b = rgb & 0xFF;
                    
                    double dx = x - cx;
                    double distance = Math.sqrt(dx * dx + dy * dy);
                    // Radial vignette calculation (shades the borders dark)
                    double factor = 1.0 - (distance / maxDistance) * 0.6;
                    factor = Math.max(0.0, Math.min(1.0, factor));
                    
                    destPixels[idx] = (a << 24) | ((int)(r * factor) << 16) | ((int)(g * factor) << 8) | (int)(b * factor);
                }
            }
        }

        private void applyGaussianBlur() {
            for (int y = startY; y < endY; y++) {
                int rowOffset = y * width;
                for (int x = 0; x < width; x++) {
                    int idx = rowOffset + x;
                    int origAlpha = (srcPixels[idx] >> 24) & 0xFF;
                    
                    long sumR = 0, sumG = 0, sumB = 0;
                    
                    // Apply 5x5 Gaussian Kernel
                    for (int ky = -KERNEL_RADIUS; ky <= KERNEL_RADIUS; ky++) {
                        int py = Math.min(Math.max(y + ky, 0), height - 1);
                        int pRowOffset = py * width;
                        int weightRowIdx = ky + KERNEL_RADIUS;
                        
                        for (int kx = -KERNEL_RADIUS; kx <= KERNEL_RADIUS; kx++) {
                            int px = Math.min(Math.max(x + kx, 0), width - 1);
                            int neighborPixel = srcPixels[pRowOffset + px];
                            int weight = GAUSSIAN_KERNEL[weightRowIdx][kx + KERNEL_RADIUS];
                            
                            sumR += ((neighborPixel >> 16) & 0xFF) * weight;
                            sumG += ((neighborPixel >> 8) & 0xFF) * weight;
                            sumB += (neighborPixel & 0xFF) * weight;
                        }
                    }
                    
                    int r = (int) (sumR / KERNEL_SUM);
                    int g = (int) (sumG / KERNEL_SUM);
                    int b = (int) (sumB / KERNEL_SUM);
                    
                    destPixels[idx] = (origAlpha << 24) | (r << 16) | (g << 8) | b;
                }
            }
        }
    }
}
