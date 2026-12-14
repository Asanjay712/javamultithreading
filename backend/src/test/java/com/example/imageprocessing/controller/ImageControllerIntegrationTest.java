package com.example.imageprocessing.controller;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest
public class ImageControllerIntegrationTest {

    @Autowired
    private WebApplicationContext webApplicationContext;

    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        this.mockMvc = MockMvcBuilders.webAppContextSetup(webApplicationContext).build();
    }

    private byte[] createSamplePngBytes(int width, int height) throws Exception {
        BufferedImage img = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        for (int y = 0; y < height; y++) {
            for (int x = 0; x < width; x++) {
                img.setRGB(x, y, (x * y) & 0xFFFFFF);
            }
        }
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        ImageIO.write(img, "png", baos);
        return baos.toByteArray();
    }

    @Test
    @DisplayName("Verify /api/images/process endpoint (Single Image Filter Pipeline)")
    void testProcessSingleImageEndpoint() throws Exception {
        byte[] pngBytes = createSamplePngBytes(200, 200);
        MockMultipartFile file = new MockMultipartFile("file", "test.png", "image/png", pngBytes);

        mockMvc.perform(multipart("/api/images/process")
                        .file(file)
                        .param("filters", "blur,sharpen,vignette")
                        .param("mode", "PARALLEL")
                        .param("threads", "8"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.name").value("test.png"))
                .andExpect(jsonPath("$.pipeline").value("BLUR → SHARPEN → VIGNETTE"))
                .andExpect(jsonPath("$.mode").value("PARALLEL"))
                .andExpect(jsonPath("$.processedImage").exists())
                .andExpect(jsonPath("$.processingTimeMs").isNumber());
    }

    @Test
    @DisplayName("Verify /api/images/process-batch endpoint (Concurrent Batch Processing)")
    void testProcessBatchEndpoint() throws Exception {
        byte[] png1 = createSamplePngBytes(100, 100);
        byte[] png2 = createSamplePngBytes(150, 150);

        MockMultipartFile file1 = new MockMultipartFile("files", "img1.png", "image/png", png1);
        MockMultipartFile file2 = new MockMultipartFile("files", "img2.png", "image/png", png2);

        mockMvc.perform(multipart("/api/images/process-batch")
                        .file(file1)
                        .file(file2)
                        .param("filters", "sepia,contrast")
                        .param("mode", "PARALLEL"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.fileCount").value(2))
                .andExpect(jsonPath("$.batchTimeMs").isNumber())
                .andExpect(jsonPath("$.results").isArray());
    }

    @Test
    @DisplayName("Verify /api/images/upload-chunk endpoint (Chunked Upload & Streaming Reassembly)")
    void testUploadChunkAndReassembly() throws Exception {
        byte[] pngBytes = createSamplePngBytes(300, 300);
        String uploadId = "test-session-123";
        int totalChunks = 2;
        int mid = pngBytes.length / 2;

        byte[] chunk0Bytes = new byte[mid];
        byte[] chunk1Bytes = new byte[pngBytes.length - mid];
        System.arraycopy(pngBytes, 0, chunk0Bytes, 0, mid);
        System.arraycopy(pngBytes, mid, chunk1Bytes, 0, chunk1Bytes.length);

        MockMultipartFile chunk0 = new MockMultipartFile("chunk", "chunk0", "application/octet-stream", chunk0Bytes);
        MockMultipartFile chunk1 = new MockMultipartFile("chunk", "chunk1", "application/octet-stream", chunk1Bytes);

        // Upload Chunk 0
        mockMvc.perform(multipart("/api/images/upload-chunk")
                        .file(chunk0)
                        .param("uploadId", uploadId)
                        .param("chunkIndex", "0")
                        .param("totalChunks", "2")
                        .param("fileName", "reassembled.png"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("chunk_received"));

        // Upload Chunk 1 (Final Chunk triggering auto-reassembly and processing)
        mockMvc.perform(multipart("/api/images/upload-chunk")
                        .file(chunk1)
                        .param("uploadId", uploadId)
                        .param("chunkIndex", "1")
                        .param("totalChunks", "2")
                        .param("fileName", "reassembled.png")
                        .param("filters", "grayscale"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("completed"))
                .andExpect(jsonPath("$.pipeline").value("GRAYSCALE"));
    }
}
