package com.example.imageprocessing.model;

import jakarta.persistence.*;
import lombok.Data;
import lombok.NoArgsConstructor;
import lombok.AllArgsConstructor;
import java.time.LocalDateTime;

@Entity
@Table(name = "image_records")
@Data
@NoArgsConstructor
@AllArgsConstructor
public class ImageRecord {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    private String name;
    private String contentType;
    private Long size;
    private Long processingTimeMs;
    private String filterApplied;
    private Integer threadCount;
    private String concurrencyMode;

    /**
     * Absolute path on the server's filesystem where the processed image was written.
     * We deliberately do NOT store raw bytes in the database — for large images that
     * would cause OOM and fill the DB. The download endpoint streams this file directly.
     */
    @Column(name = "processed_file_path", length = 1024)
    private String processedFilePath;

    /** Processing status: PENDING | PROCESSING | COMPLETED | FAILED */
    @Column(name = "status", length = 16)
    private String status = "COMPLETED";

    private LocalDateTime createdAt;
}

