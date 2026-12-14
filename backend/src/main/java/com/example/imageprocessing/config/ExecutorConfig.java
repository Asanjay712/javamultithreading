package com.example.imageprocessing.config;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableAsync;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ForkJoinPool;

/**
 * Thread pool configuration for image processing.
 *
 * Two pools are used:
 *  1. batchExecutorService — fixed pool for dispatching batch HTTP requests concurrently.
 *  2. imageFilterPool      — ForkJoinPool for pixel-level parallel work inside each filter pass.
 *     Sharing this pool eliminates the massive thread-churn of creating a new pool per filter call.
 *  3. asyncTaskExecutor    — Spring @Async executor for fire-and-forget processing jobs.
 */
@EnableAsync
@Configuration
public class ExecutorConfig {

    /** Batch dispatcher pool: one thread per CPU core, reused across all batch HTTP requests. */
    @Bean(destroyMethod = "shutdownNow")
    public ExecutorService batchExecutorService() {
        int cores = Runtime.getRuntime().availableProcessors();
        return Executors.newFixedThreadPool(Math.max(2, cores));
    }

    /**
     * Shared ForkJoinPool for pixel-parallel filter work.
     * Using work-stealing (ForkJoinPool) rather than fixed thread pool gives better
     * throughput when slice sizes are uneven or tasks are stalled on memory bandwidth.
     * Parallelism = cores * 2 to keep all CPUs busy during IO-heavy pixel reads.
     */
    @Bean(destroyMethod = "shutdown")
    public ForkJoinPool imageFilterPool() {
        int parallelism = Math.max(2, Runtime.getRuntime().availableProcessors() * 2);
        return new ForkJoinPool(parallelism);
    }

    /**
     * Spring @Async executor — used by processImageAsync() so large single-file jobs
     * run off the HTTP thread and the client can poll for status.
     */
    @Bean(name = "asyncImageExecutor")
    public ThreadPoolTaskExecutor asyncImageExecutor() {
        ThreadPoolTaskExecutor exec = new ThreadPoolTaskExecutor();
        int cores = Runtime.getRuntime().availableProcessors();
        exec.setCorePoolSize(cores);
        exec.setMaxPoolSize(cores * 2);
        exec.setQueueCapacity(500);
        exec.setThreadNamePrefix("async-img-");
        exec.setWaitForTasksToCompleteOnShutdown(true);
        exec.setAwaitTerminationSeconds(60);
        exec.initialize();
        return exec;
    }
}

