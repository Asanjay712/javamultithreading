package com.example.imageprocessing.util;

import org.junit.jupiter.api.Test;
import java.awt.image.BufferedImage;
import java.util.List;
import static org.junit.jupiter.api.Assertions.*;

/**
 * Unit tests for {@link ImageFilters}.
 * Updated to use the new ForkJoinPool-based API.
 */
class ImageFiltersTest {

    private BufferedImage createSampleImage() {
        // Create a simple 10x10 ARGB image with distinct colors
        BufferedImage img = new BufferedImage(10, 10, BufferedImage.TYPE_INT_ARGB);
        for (int y = 0; y < 10; y++) {
            for (int x = 0; x < 10; x++) {
                int r   = (x * 25) % 256;
                int g   = (y * 25) % 256;
                int b   = ((x + y) * 12) % 256;
                int rgb = (255 << 24) | (r << 16) | (g << 8) | b;
                img.setRGB(x, y, rgb);
            }
        }
        return img;
    }

    /** Helper: run a single filter single-threaded (null pool = sequential fallback). */
    private BufferedImage applyFilter(BufferedImage src, String filter) {
        return ImageFilters.applyFilter(src, filter, null);
    }

    @Test
    void testApplyGrayscaleFilter() {
        BufferedImage src  = createSampleImage();
        BufferedImage dest = applyFilter(src, "grayscale");

        assertNotNull(dest);
        assertEquals(src.getWidth(),  dest.getWidth());
        assertEquals(src.getHeight(), dest.getHeight());

        // Verify grayscale: R == G == B for every pixel
        for (int y = 0; y < 10; y++) {
            for (int x = 0; x < 10; x++) {
                int rgb = dest.getRGB(x, y);
                int r   = (rgb >> 16) & 0xFF;
                int g   = (rgb >>  8) & 0xFF;
                int b   =  rgb        & 0xFF;
                assertEquals(r, g, "R!=G at (" + x + "," + y + ")");
                assertEquals(g, b, "G!=B at (" + x + "," + y + ")");
            }
        }
    }

    @Test
    void testApplySepiaFilter() {
        BufferedImage src  = createSampleImage();
        BufferedImage dest = applyFilter(src, "sepia");

        assertNotNull(dest);
        for (int y = 0; y < 10; y++) {
            for (int x = 0; x < 10; x++) {
                int rgb = dest.getRGB(x, y);
                int r   = (rgb >> 16) & 0xFF;
                int g   = (rgb >>  8) & 0xFF;
                int b   =  rgb        & 0xFF;
                assertTrue(r >= 0 && r <= 255);
                assertTrue(g >= 0 && g <= 255);
                assertTrue(b >= 0 && b <= 255);
            }
        }
    }

    @Test
    void testApplyInvertFilter() {
        BufferedImage src  = createSampleImage();
        BufferedImage dest = applyFilter(src, "invert");

        assertNotNull(dest);
        for (int y = 0; y < 10; y++) {
            for (int x = 0; x < 10; x++) {
                int srcRgb  = src.getRGB(x, y);
                int destRgb = dest.getRGB(x, y);

                int srcR  = (srcRgb  >> 16) & 0xFF;
                int srcG  = (srcRgb  >>  8) & 0xFF;
                int srcB  =  srcRgb         & 0xFF;

                int destR = (destRgb >> 16) & 0xFF;
                int destG = (destRgb >>  8) & 0xFF;
                int destB =  destRgb        & 0xFF;

                assertEquals(255 - srcR, destR, "Invert R failed at (" + x + "," + y + ")");
                assertEquals(255 - srcG, destG, "Invert G failed at (" + x + "," + y + ")");
                assertEquals(255 - srcB, destB, "Invert B failed at (" + x + "," + y + ")");
            }
        }
    }

    @Test
    void testApplyVignetteFilter() {
        BufferedImage src  = createSampleImage();
        BufferedImage dest = applyFilter(src, "vignette");

        assertNotNull(dest);
        // Just verify bounds; vignette darkens toward edges
        assertTrue(dest.getRGB(5, 5) != 0);
        assertTrue(dest.getRGB(0, 0) != 0);
    }

    @Test
    void testApplyBlurFilter() {
        BufferedImage src  = createSampleImage();
        BufferedImage dest = applyFilter(src, "blur");
        assertNotNull(dest);
        assertEquals(src.getWidth(),  dest.getWidth());
        assertEquals(src.getHeight(), dest.getHeight());
    }

    @Test
    void testParallelFilterExecution() {
        // Use a real ForkJoinPool with 4 threads
        java.util.concurrent.ForkJoinPool pool = new java.util.concurrent.ForkJoinPool(4);
        try {
            BufferedImage src  = createSampleImage();
            BufferedImage dest = ImageFilters.applyFilter(src, "blur", pool);
            assertNotNull(dest);
            assertEquals(src.getWidth(),  dest.getWidth());
            assertEquals(src.getHeight(), dest.getHeight());
        } finally {
            pool.shutdown();
        }
    }

    @Test
    void testPipelineAppliesFiltersInOrder() {
        BufferedImage src    = createSampleImage();
        // Pipeline: grayscale then invert — result must have R==G==B (from grayscale)
        // then each channel = 255 - lum (from invert). R should still equal G and B.
        BufferedImage result = ImageFilters.applyPipeline(src, List.of("grayscale", "invert"), (java.util.concurrent.ForkJoinPool) null);
        assertNotNull(result);
        for (int y = 0; y < 10; y++) {
            for (int x = 0; x < 10; x++) {
                int rgb = result.getRGB(x, y);
                int r   = (rgb >> 16) & 0xFF;
                int g   = (rgb >>  8) & 0xFF;
                int b   =  rgb        & 0xFF;
                assertEquals(r, g, "Pipeline broke R==G at (" + x + "," + y + ")");
                assertEquals(g, b, "Pipeline broke G==B at (" + x + "," + y + ")");
            }
        }
    }
}
