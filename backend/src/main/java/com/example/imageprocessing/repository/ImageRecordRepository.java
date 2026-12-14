package com.example.imageprocessing.repository;

import com.example.imageprocessing.model.ImageRecord;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;

@Repository
public interface ImageRecordRepository extends JpaRepository<ImageRecord, Long> {
    // Return only the 50 most recent records — avoids full table scan as history grows
    List<ImageRecord> findTop50ByOrderByCreatedAtDesc();
}
