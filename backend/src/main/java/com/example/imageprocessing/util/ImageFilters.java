package com.example.imageprocessing.util;

import java.awt.image.BufferedImage;
import java.util.List;
import java.util.concurrent.ForkJoinPool;
import java.util.concurrent.RecursiveAction;

/**
 * High-performance multithreaded image filter engine.
 *
 * <p>Supports a PIPELINE of filters applied sequentially:
 * <pre>
 *   applyPipeline(src, List.of("sharpen","vignette","cool"), pool);
 * </pre>
 *
 * <p>Key design choices for large-image (1 GB+) safety:
 * <ul>
 *   <li>Accepts a <em>shared</em> {@link ForkJoinPool} — no new pool is created per call
 *       (the old pattern created &amp; destroyed a thread pool on every single filter pass,
 *       causing massive thread churn under load).</li>
 *   <li>Uses {@link RecursiveAction} work-stealing tasks that split the image into
 *       horizontal bands recursively, keeping all CPU cores saturated with minimal
 *       overhead per pixel row.</li>
 *   <li>Works exclusively on raw {@code int[]} pixel arrays obtained via
 *       {@link BufferedImage#getRGB} — avoids per-pixel object allocations.</li>
 *   <li>Uses {@code TYPE_INT_RGB} for JPEG (no alpha), saving 25 % memory per image.</li>
 * </ul>
 */
public class ImageFilters {

    // ─── Minimum band size before we stop splitting (tune for cache locality) ──
    private static final int MIN_ROWS_PER_TASK = 16;

    // ─── Kernels ──────────────────────────────────────────────────────────────

    /** 7×7 Gaussian — smooth, heavy blur. */
    private static final int[][] GAUSSIAN_7 = {
        { 1,  6, 15, 20, 15,  6,  1},
        { 6, 36, 90,120, 90, 36,  6},
        {15, 90,225,300,225, 90, 15},
        {20,120,300,400,300,120, 20},
        {15, 90,225,300,225, 90, 15},
        { 6, 36, 90,120, 90, 36,  6},
        { 1,  6, 15, 20, 15,  6,  1}
    };
    private static final int GAUSSIAN_7_SUM    = 4096;
    private static final int GAUSSIAN_7_RADIUS = 3;

    /** Sharpening (Unsharp Mask style Laplacian). */
    private static final int[][] SHARPEN_KERNEL = {
        { 0, -1,  0},
        {-1,  9, -1},
        { 0, -1,  0}
    };

    /** Emboss kernel. */
    private static final int[][] EMBOSS_KERNEL = {
        {-2, -1,  0},
        {-1,  1,  1},
        { 0,  1,  2}
    };

    // ─── Pipeline Entry Point ─────────────────────────────────────────────────

    /**
     * Apply an ordered list of filters sequentially.
     * Each pass is parallelised internally using the shared {@code pool}.
     * Pass {@code null} for {@code pool} to run single-threaded.
     *
     * @param src     source image
     * @param filters ordered filter names
     * @param pool    shared ForkJoinPool (may be null → sequential)
     * @return final processed BufferedImage
     */
    public static BufferedImage applyPipeline(
            BufferedImage src,
            List<String> filters,
            ForkJoinPool pool) {

        BufferedImage current = src;
        for (String f : filters) {
            current = applyFilter(current, f.trim().toLowerCase(), pool);
        }
        return current;
    }

    /**
     * Legacy overload kept for callers that pass a boolean + thread count.
     * Internally delegates to the ForkJoinPool overload.
     */
    public static BufferedImage applyPipeline(
            BufferedImage src,
            List<String> filters,
            boolean parallel,
            int threadCount) {

        if (!parallel || threadCount <= 1) {
            return applyPipeline(src, filters, (ForkJoinPool) null);
        }
        // Create a temporary pool only when the caller explicitly passes thread count
        // (legacy path — prefer the shared-pool overload for new code).
        ForkJoinPool tmp = new ForkJoinPool(Math.min(threadCount, Runtime.getRuntime().availableProcessors() * 2));
        try {
            return applyPipeline(src, filters, tmp);
        } finally {
            tmp.shutdown();
        }
    }

    /** Apply a single named filter using the shared pool. */
    public static BufferedImage applyFilter(
            BufferedImage src,
            String filterType,
            ForkJoinPool pool) {

        int width  = src.getWidth();
        int height = src.getHeight();

        int[] srcPixels  = src.getRGB(0, 0, width, height, null, 0, width);
        int[] destPixels = new int[width * height];

        FilterBandAction task = new FilterBandAction(
                0, height, width, height, srcPixels, destPixels, filterType);

        if (pool != null && height > MIN_ROWS_PER_TASK * 2) {
            pool.invoke(task);
        } else {
            task.compute(); // single-threaded fallback
        }

        // Use TYPE_INT_RGB for speed when we know there is no alpha channel
        boolean hasAlpha = src.getColorModel().hasAlpha();
        int imageType = hasAlpha ? BufferedImage.TYPE_INT_ARGB : BufferedImage.TYPE_INT_RGB;
        BufferedImage dest = new BufferedImage(width, height, imageType);
        dest.setRGB(0, 0, width, height, destPixels, 0, width);
        return dest;
    }

    // ─── RecursiveAction band splitter ────────────────────────────────────────

    private static final class FilterBandAction extends RecursiveAction {
        private final int startY, endY, width, height;
        private final int[] src, dest;
        private final String filter;

        FilterBandAction(int startY, int endY, int width, int height,
                         int[] src, int[] dest, String filter) {
            this.startY = startY; this.endY = endY;
            this.width  = width;  this.height = height;
            this.src    = src;    this.dest   = dest;
            this.filter = filter;
        }

        @Override
        protected void compute() {
            int rows = endY - startY;
            if (rows <= MIN_ROWS_PER_TASK) {
                // Base case — process this band directly
                new FilterSliceTask(startY, endY, width, height, src, dest, filter).run();
                return;
            }
            // Split into two halves
            int mid = startY + (rows / 2);
            FilterBandAction left  = new FilterBandAction(startY, mid,  width, height, src, dest, filter);
            FilterBandAction right = new FilterBandAction(mid, endY,    width, height, src, dest, filter);
            invokeAll(left, right);
        }
    }

    // ─── Single-band slice task (leaf of the recursive split) ────────────────

    private static final class FilterSliceTask implements Runnable {
        private final int startY, endY, width, height;
        private final int[] src, dest;
        private final String filter;

        FilterSliceTask(int startY, int endY, int width, int height,
                        int[] src, int[] dest, String filter) {
            this.startY = startY; this.endY = endY;
            this.width  = width;  this.height = height;
            this.src    = src;    this.dest   = dest;
            this.filter = filter;
        }

        @Override
        public void run() {
            switch (filter) {
                case "grayscale"   -> grayscale();
                case "sepia"       -> sepia();
                case "invert"      -> invert();
                case "vignette"    -> vignette();
                case "blur"        -> gaussianBlur();
                case "sharpen"     -> convolve3x3(SHARPEN_KERNEL, 1, 0);
                case "emboss"      -> convolve3x3(EMBOSS_KERNEL,  1, 128);
                case "edge"        -> edgeSobel();
                case "brightness"  -> brightness(40);
                case "contrast"    -> contrast(1.4f);
                case "cool"        -> colorShift(-20, 0, +30);
                case "warm"        -> colorShift(+30, +10, -20);
                default            -> System.arraycopy(src, startY * width, dest,
                                         startY * width, (endY - startY) * width);
            }
        }

        // ── Pixel helpers ──────────────────────────────────────────────────────
        private static int clamp(int v) { return v < 0 ? 0 : (v > 255 ? 255 : v); }

        // ── Filter Implementations ─────────────────────────────────────────────

        private void grayscale() {
            for (int y = startY; y < endY; y++) {
                int off = y * width;
                for (int x = 0; x < width; x++) {
                    int p = src[off + x];
                    int a = (p >> 24) & 0xFF;
                    int r = (p >> 16) & 0xFF;
                    int g = (p >>  8) & 0xFF;
                    int b =  p        & 0xFF;
                    int lum = (int)(0.2126 * r + 0.7152 * g + 0.0722 * b);
                    dest[off + x] = (a << 24) | (lum << 16) | (lum << 8) | lum;
                }
            }
        }

        private void sepia() {
            for (int y = startY; y < endY; y++) {
                int off = y * width;
                for (int x = 0; x < width; x++) {
                    int p = src[off + x];
                    int a = (p >> 24) & 0xFF;
                    int r = (p >> 16) & 0xFF;
                    int g = (p >>  8) & 0xFF;
                    int b =  p        & 0xFF;
                    int tr = clamp((int)(0.393*r + 0.769*g + 0.189*b));
                    int tg = clamp((int)(0.349*r + 0.686*g + 0.168*b));
                    int tb = clamp((int)(0.272*r + 0.534*g + 0.131*b));
                    dest[off + x] = (a << 24) | (tr << 16) | (tg << 8) | tb;
                }
            }
        }

        private void invert() {
            for (int y = startY; y < endY; y++) {
                int off = y * width;
                for (int x = 0; x < width; x++) {
                    int p = src[off + x];
                    int a = (p >> 24) & 0xFF;
                    dest[off + x] = (a << 24)
                        | ((255 - ((p >> 16) & 0xFF)) << 16)
                        | ((255 - ((p >>  8) & 0xFF)) <<  8)
                        |  (255 - ( p        & 0xFF));
                }
            }
        }

        private void vignette() {
            double cx     = width  / 2.0;
            double cy     = height / 2.0;
            double maxDist = Math.sqrt(cx * cx + cy * cy);
            for (int y = startY; y < endY; y++) {
                int    off = y * width;
                double dy  = y - cy;
                double dy2 = dy * dy;
                for (int x = 0; x < width; x++) {
                    int    p  = src[off + x];
                    int    a  = (p >> 24) & 0xFF;
                    int    r  = (p >> 16) & 0xFF;
                    int    g  = (p >>  8) & 0xFF;
                    int    b  =  p        & 0xFF;
                    double dx  = x - cx;
                    double t   = Math.sqrt(dx * dx + dy2) / maxDist;
                    double fac = Math.max(0.0, 1.0 - 0.75 * (t * t * (3 - 2 * t)));
                    dest[off + x] = (a << 24)
                        | (clamp((int)(r * fac)) << 16)
                        | (clamp((int)(g * fac)) <<  8)
                        |  clamp((int)(b * fac));
                }
            }
        }

        private void gaussianBlur() {
            for (int y = startY; y < endY; y++) {
                int off = y * width;
                for (int x = 0; x < width; x++) {
                    int origAlpha = (src[off + x] >> 24) & 0xFF;
                    long sumR = 0, sumG = 0, sumB = 0;
                    for (int ky = -GAUSSIAN_7_RADIUS; ky <= GAUSSIAN_7_RADIUS; ky++) {
                        int py   = Math.min(Math.max(y + ky, 0), height - 1);
                        int pOff = py * width;
                        int wRow = ky + GAUSSIAN_7_RADIUS;
                        for (int kx = -GAUSSIAN_7_RADIUS; kx <= GAUSSIAN_7_RADIUS; kx++) {
                            int px = Math.min(Math.max(x + kx, 0), width - 1);
                            int np = src[pOff + px];
                            int w  = GAUSSIAN_7[wRow][kx + GAUSSIAN_7_RADIUS];
                            sumR  += ((np >> 16) & 0xFF) * w;
                            sumG  += ((np >>  8) & 0xFF) * w;
                            sumB  +=  (np        & 0xFF) * w;
                        }
                    }
                    dest[off + x] = (origAlpha << 24)
                        | ((int)(sumR / GAUSSIAN_7_SUM) << 16)
                        | ((int)(sumG / GAUSSIAN_7_SUM) <<  8)
                        |  (int)(sumB / GAUSSIAN_7_SUM);
                }
            }
        }

        private void convolve3x3(int[][] kernel, int divisor, int bias) {
            for (int y = startY; y < endY; y++) {
                int off = y * width;
                for (int x = 0; x < width; x++) {
                    int origAlpha = (src[off + x] >> 24) & 0xFF;
                    int sumR = 0, sumG = 0, sumB = 0;
                    for (int ky = -1; ky <= 1; ky++) {
                        int py   = Math.min(Math.max(y + ky, 0), height - 1);
                        int pOff = py * width;
                        for (int kx = -1; kx <= 1; kx++) {
                            int px = Math.min(Math.max(x + kx, 0), width - 1);
                            int np = src[pOff + px];
                            int w  = kernel[ky + 1][kx + 1];
                            sumR  += ((np >> 16) & 0xFF) * w;
                            sumG  += ((np >>  8) & 0xFF) * w;
                            sumB  +=  (np        & 0xFF) * w;
                        }
                    }
                    dest[off + x] = (origAlpha << 24)
                        | (clamp(sumR / divisor + bias) << 16)
                        | (clamp(sumG / divisor + bias) <<  8)
                        |  clamp(sumB / divisor + bias);
                }
            }
        }

        private void edgeSobel() {
            int[] gx = {-1, 0, 1,  -2, 0, 2,  -1, 0, 1};
            int[] gy = {-1,-2,-1,   0, 0, 0,   1, 2, 1};
            for (int y = startY; y < endY; y++) {
                int off = y * width;
                for (int x = 0; x < width; x++) {
                    int origAlpha = (src[off + x] >> 24) & 0xFF;
                    int pxGxR = 0, pxGyR = 0;
                    int pxGxG = 0, pxGyG = 0;
                    int pxGxB = 0, pxGyB = 0;
                    int ki = 0;
                    for (int ky = -1; ky <= 1; ky++) {
                        int py   = Math.min(Math.max(y + ky, 0), height - 1);
                        int pOff = py * width;
                        for (int kx = -1; kx <= 1; kx++, ki++) {
                            int px = Math.min(Math.max(x + kx, 0), width - 1);
                            int np = src[pOff + px];
                            int r  = (np >> 16) & 0xFF;
                            int g  = (np >>  8) & 0xFF;
                            int b  =  np        & 0xFF;
                            pxGxR += gx[ki] * r; pxGyR += gy[ki] * r;
                            pxGxG += gx[ki] * g; pxGyG += gy[ki] * g;
                            pxGxB += gx[ki] * b; pxGyB += gy[ki] * b;
                        }
                    }
                    int er = clamp((int) Math.sqrt(pxGxR*pxGxR + pxGyR*pxGyR));
                    int eg = clamp((int) Math.sqrt(pxGxG*pxGxG + pxGyG*pxGyG));
                    int eb = clamp((int) Math.sqrt(pxGxB*pxGxB + pxGyB*pxGyB));
                    dest[off + x] = (origAlpha << 24) | (er << 16) | (eg << 8) | eb;
                }
            }
        }

        private void brightness(int delta) {
            for (int y = startY; y < endY; y++) {
                int off = y * width;
                for (int x = 0; x < width; x++) {
                    int p = src[off + x];
                    int a = (p >> 24) & 0xFF;
                    int r = clamp(((p >> 16) & 0xFF) + delta);
                    int g = clamp(((p >>  8) & 0xFF) + delta);
                    int b = clamp(( p        & 0xFF) + delta);
                    dest[off + x] = (a << 24) | (r << 16) | (g << 8) | b;
                }
            }
        }

        private void contrast(float factor) {
            for (int y = startY; y < endY; y++) {
                int off = y * width;
                for (int x = 0; x < width; x++) {
                    int p = src[off + x];
                    int a = (p >> 24) & 0xFF;
                    int r = clamp((int)(((((p >> 16) & 0xFF) - 128) * factor) + 128));
                    int g = clamp((int)(((((p >>  8) & 0xFF) - 128) * factor) + 128));
                    int b = clamp((int)(((( p        & 0xFF) - 128) * factor) + 128));
                    dest[off + x] = (a << 24) | (r << 16) | (g << 8) | b;
                }
            }
        }

        private void colorShift(int dr, int dg, int db) {
            for (int y = startY; y < endY; y++) {
                int off = y * width;
                for (int x = 0; x < width; x++) {
                    int p = src[off + x];
                    int a = (p >> 24) & 0xFF;
                    int r = clamp(((p >> 16) & 0xFF) + dr);
                    int g = clamp(((p >>  8) & 0xFF) + dg);
                    int b = clamp(( p        & 0xFF) + db);
                    dest[off + x] = (a << 24) | (r << 16) | (g << 8) | b;
                }
            }
        }
    }
}
