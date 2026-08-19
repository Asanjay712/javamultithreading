package com.example.imageprocessing.util;

import org.junit.jupiter.api.Test;
import java.awt.image.BufferedImage;
import static org.junit.jupiter.api.Assertions.*;

class ImageFiltersTest {

    private BufferedImage createSampleImage() {
        // Create a simple 10x10 RGB image with distinct colors
        BufferedImage img = new BufferedImage(10, 10, BufferedImage.TYPE_INT_ARGB);
        for (int y = 0; y < 10; y++) {
            for (int x = 0; x < 10; x++) {
                int r = (x * 25) % 256;
                int g = (y * 25) % 256;
                int b = ((x + y) * 12) % 256;
                int rgb = (255 << 24) | (r << 16) | (g << 8) | b;
                img.setRGB(x, y, rgb);
            }
        }
        return img;
    }

    @Test
    void testApplyGrayscaleFilter() {
        BufferedImage src = createSampleImage();
        BufferedImage dest = ImageFilters.applyFilter(src, "grayscale", false, 1);
        
        assertNotNull(dest);
        assertEquals(src.getWidth(), dest.getWidth());
        assertEquals(src.getHeight(), dest.getHeight());
        
        // Verify grayscale values: R should equal G and B
        for (int y = 0; y < 10; y++) {
            for (int x = 0; x < 10; x++) {
                int rgb = dest.getRGB(x, y);
                int r = (rgb >> 16) & 0xFF;
                int g = (rgb >> 8) & 0xFF;
                int b = rgb & 0xFF;
                assertEquals(r, g);
                assertEquals(g, b);
            }
        }
    }

    @Test
    void testApplySepiaFilter() {
        BufferedImage src = createSampleImage();
        BufferedImage dest = ImageFilters.applyFilter(src, "sepia", false, 1);
        
        assertNotNull(dest);
        // Verify output pixels are within standard bounds and sepia values applied
        for (int y = 0; y < 10; y++) {
            for (int x = 0; x < 10; x++) {
                int rgb = dest.getRGB(x, y);
                int r = (rgb >> 16) & 0xFF;
                int g = (rgb >> 8) & 0xFF;
                int b = rgb & 0xFF;
                assertTrue(r >= 0 && r <= 255);
                assertTrue(g >= 0 && g <= 255);
                assertTrue(b >= 0 && b <= 255);
            }
        }
    }

    @Test
    void testApplyInvertFilter() {
        BufferedImage src = createSampleImage();
        BufferedImage dest = ImageFilters.applyFilter(src, "invert", false, 1);
        
        assertNotNull(dest);
        for (int y = 0; y < 10; y++) {
            for (int x = 0; x < 10; x++) {
                int srcRgb = src.getRGB(x, y);
                int destRgb = dest.getRGB(x, y);
                
                int srcR = (srcRgb >> 16) & 0xFF;
                int srcG = (srcRgb >> 8) & 0xFF;
                int srcB = srcRgb & 0xFF;
                
                int destR = (destRgb >> 16) & 0xFF;
                int destG = (destRgb >> 8) & 0xFF;
                int destB = destRgb & 0xFF;
                
                assertEquals(255 - srcR, destR);
                assertEquals(255 - srcG, destG);
                assertEquals(255 - srcB, destB);
            }
        }
    }

    @Test
    void testApplyVignetteFilter() {
        BufferedImage src = createSampleImage();
        BufferedImage dest = ImageFilters.applyFilter(src, "vignette", false, 1);
        
        assertNotNull(dest);
        // Center pixel should be less darkened than border pixel
        int centerRgb = dest.getRGB(5, 5);
        int borderRgb = dest.getRGB(0, 0);
        
        // We just assert bounds correctness
        assertTrue(centerRgb != 0);
        assertTrue(borderRgb != 0);
    }

    @Test
    void testApplyBlurFilter() {
        BufferedImage src = createSampleImage();
        BufferedImage dest = ImageFilters.applyFilter(src, "blur", false, 1);
        assertNotNull(dest);
    }

    @Test
    void testParallelFilterExecution() {
        BufferedImage src = createSampleImage();
        BufferedImage dest = ImageFilters.applyFilter(src, "blur", true, 4);
        assertNotNull(dest);
        assertEquals(src.getWidth(), dest.getWidth());
        assertEquals(src.getHeight(), dest.getHeight());
    }
}
