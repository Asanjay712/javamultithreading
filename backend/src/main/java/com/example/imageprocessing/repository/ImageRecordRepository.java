package com.example.imageprocessing.repository;

import com.example.imageprocessing.model.ImageRecord;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

@Repository
public interface ImageRecordRepository extends JpaRepository<ImageRecord, Long> {
}
