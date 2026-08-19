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

    // Map byte[] directly to VARBINARY/bytea without @Lob to ensure compatibility across H2 and PostgreSQL without OID issues
    @Column(name = "original_data", length = 52428800) // Up to 50MB
    private byte[] originalData;

    @Column(name = "processed_data", length = 52428800) // Up to 50MB
    private byte[] processedData;

    private LocalDateTime createdAt;
}
