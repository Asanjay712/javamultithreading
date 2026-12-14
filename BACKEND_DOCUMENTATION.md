# ☕ Backend Architecture & Technical Documentation

---

## 1. Overview & Technology Stack

The backend is an enterprise-grade, high-throughput multithreaded image processing engine built with Java 21 and Spring Boot. It uses pixel-level divide-and-conquer parallel algorithms, stream-based memory management, asynchronous job scheduling, and non-blocking disk I/O to process high-resolution images rapidly without risking Out-Of-Memory (OOM) failures.

```
┌────────────────────────────────────────────────────────────────────────┐
│                          SPRING BOOT BACKEND                           │
│  Java 21  •  Spring Web MVC  •  Spring Data JPA  •  ForkJoinPool       │
└──────────────────────────────────┬─────────────────────────────────────┘
                                   │
       ┌───────────────────────────┼────────────────────────────┐
       ▼                           ▼                            ▼
┌──────────────────┐     ┌───────────────────┐        ┌──────────────────┐
│ Controller Layer │     │   Service Layer   │        │ Concurrency Core │
│ • /process       │────▶│ ImageProcessing-  │───────▶│ ImageFilters     │
│ • /process-batch │     │   Service         │        │ • ForkJoinPool   │
│ • /upload-chunk  │     │ • Stream piping   │        │ • RecursiveAction│
│ • /download/{id} │     │ • Async dispatch  │        │ • Int[] Kernels  │
└──────────────────┘     └─────────┬─────────┘        └──────────────────┘
                                   │
                   ┌───────────────┴───────────────┐
                   ▼                               ▼
       ┌───────────────────────┐       ┌───────────────────────┐
       │   Storage Layer       │       │    Database Layer     │
       │ • ./processed-images  │       │ • H2 File DB / Postgres│
       │ • 64KB Chunk Streaming│       │ • ImageRecord Entity  │
       └───────────────────────┘       └───────────────────────┘
```

### Core Technologies

| Technology | Version / Specification | Purpose in Project |
| :--- | :--- | :--- |
| **Java** | `Java 21 (LTS)` | Modern language runtime, fast switch expressions, virtual-thread friendly structure, and native 64-bit primitive operations. |
| **Spring Boot** | `4.1.0` / Web Starter | Application container, dependency injection, embedded Tomcat tuning, multipart configuration, and lifecycle management. |
| **Java Concurrency Framework** | `java.util.concurrent` | `ForkJoinPool`, `RecursiveAction`, `ThreadPoolTaskExecutor`, and `CompletableFuture` for fine-grained parallel task execution. |
| **Spring Data JPA & Hibernate** | Jakarta Persistence | Object-Relational Mapping (ORM) and automated schema generation for tracking image audit history. |
| **H2 Database & PostgreSQL** | File-based H2 & PG Driver | Persistent storage of operational metadata, execution times, thread configurations, and file paths. |
| **Project Lombok** | Latest | Boilerplate reduction for data models, getters, setters, constructors, and `@Slf4j` logging. |
| **Java 2D & ImageIO** | `javax.imageio`, `BufferedImage` | Low-level pixel decoding, color model mapping, and raster buffer manipulation. |

---

## 2. Multithreading & Concurrency Architecture

### A. ForkJoinPool & RecursiveAction (Pixel-Level Work Stealing)
Instead of processing an image row-by-row on a single thread or constantly instantiating new thread pools per filter pass, the backend uses a **shared work-stealing `ForkJoinPool`**.

```
                           Source Image (Width x Height)
                     ┌───────────────────────────────────────┐
                     │          FilterBandAction             │
                     │          Rows: 0 to Height            │
                     └───────────────────┬───────────────────┘
                                         │ Split (mid = Height / 2)
                    ┌────────────────────┴────────────────────┐
                    ▼                                         ▼
         ┌─────────────────────┐                   ┌─────────────────────┐
         │  FilterBandAction   │                   │  FilterBandAction   │
         │  Rows: 0 to Mid     │                   │  Rows: Mid to Height│
         └──────────┬──────────┘                   └──────────┬──────────┘
                    │ (Recursively split until rows <= 16)    │
                    ▼                                         ▼
         ┌─────────────────────┐                   ┌─────────────────────┐
         │   FilterSliceTask   │                   │   FilterSliceTask   │
         │ (Executed on Core 1)│                   │ (Executed on Core 2)│
         └─────────────────────┘                   └─────────────────────┘
```

- **Divide and Conquer**: The image raster is split horizontally into sub-bands.
- **Threshold (`MIN_ROWS_PER_TASK = 16`)**: Tasks continue to divide recursively until the slice height is $\le 16$ rows. This ensures optimal CPU cache locality (L1/L2 cache) and minimizes context switching.
- **Work-Stealing Algorithm**: If one CPU core finishes its pixel band faster than others, it automatically steals pending band tasks from the deques of busier threads, ensuring 100% CPU core utilization.

### B. Thread Pool Configuration (`ExecutorConfig.java`)
Three specialized thread pools are isolated to prevent resource starvation:
1. **`imageFilterPool` (`ForkJoinPool`)**:
   - Parallelism: $\text{Available Processors} \times 2$.
   - Dedicated exclusively to raw pixel manipulation and convolution math.
2. **`batchExecutorService` (`FixedThreadPool`)**:
   - Size: Number of CPU cores ($\ge 2$).
   - Handles parallel processing of multiple independent image files during batch uploads.
3. **`asyncImageExecutor` (`ThreadPoolTaskExecutor`)**:
   - Core Pool: CPU Cores | Max Pool: $\text{Cores} \times 2$ | Queue Capacity: 500 tasks.
   - Dedicated to Spring `@Async` background jobs and polling status resolution.

---

## 3. Image Processing & Filter Engineering (`ImageFilters.java`)

All filter computations operate directly on flat 1D primitive `int[]` pixel arrays obtained via `BufferedImage.getRGB()`. This eliminates the massive memory overhead of creating millions of `java.awt.Color` objects.

```
Pixel Representation (32-bit ARGB Integer):
[ AAAAAAAA | RRRRRRRR | GGGGGGGG | BBBBBBBB ]
 31      24 23      16 15       8 7        0
```

### Mathematical Filter Formulations

#### 1. Gaussian Blur (7×7 Kernel)
Uses a normalized 2D Gaussian distribution kernel ($Sum = 4096 = 2^{12}$, enabling efficient division):
$$Kernel = \begin{bmatrix}
1 & 6 & 15 & 20 & 15 & 6 & 1 \\
6 & 36 & 90 & 120 & 90 & 36 & 6 \\
15 & 90 & 225 & 300 & 225 & 90 & 15 \\
20 & 120 & 300 & 400 & 300 & 120 & 20 \\
15 & 90 & 225 & 300 & 225 & 90 & 15 \\
6 & 36 & 90 & 120 & 90 & 36 & 6 \\
1 & 6 & 15 & 20 & 15 & 6 & 1
\end{bmatrix}$$

#### 2. Sobel Edge Detection
Computes the gradient magnitude from horizontal ($G_x$) and vertical ($G_y$) convolution:
$$G_x = \begin{bmatrix} -1 & 0 & +1 \\ -2 & 0 & +2 \\ -1 & 0 & +1 \end{bmatrix}, \quad G_y = \begin{bmatrix} -1 & -2 & -1 \\ 0 & 0 & 0 \\ +1 & +2 & +1 \end{bmatrix}$$
$$\text{Magnitude} = \min\left(255, \sqrt{G_x^2 + G_y^2}\right)$$

#### 3. Unsharp Mask Sharpening
Highlights high-frequency edge components using a 3×3 Laplacian kernel:
$$Kernel = \begin{bmatrix} 0 & -1 & 0 \\ -1 & 9 & -1 \\ 0 & -1 & 0 \end{bmatrix}$$

#### 4. Rec.709 Grayscale Conversion
Applies human eye perceptual luminance weighting:
$$Y = 0.2126 \cdot R + 0.7152 \cdot G + 0.0722 \cdot B$$

#### 5. Sepia Tone Matrix
$$R' = \min(255, 0.393R + 0.769G + 0.189B)$$
$$G' = \min(255, 0.349R + 0.686G + 0.168B)$$
$$B' = \min(255, 0.272R + 0.534G + 0.131B)$$

#### 6. Radial Vignette Decay
Darkens pixels based on normalized Euclidean distance $t$ from the image center $(c_x, c_y)$:
$$t = \frac{\sqrt{(x - c_x)^2 + (y - c_y)^2}}{\text{maxDistance}}$$
$$\text{Factor} = \max\left(0.0, 1.0 - 0.75 \cdot (t^2 \cdot (3 - 2t))\right)$$

---

## 4. Large-File Safety & Zero-OOM Architecture

Processing large images (100 MB to 1 GB+) easily exhausts server memory if not carefully designed. The backend enforces five strict memory safety rules:

1. **Direct Stream Ingestion**: `ImageController` passes `file.getInputStream()` directly to `ImageIO.read()`. It avoids calling `file.getBytes()`, preventing large heap byte arrays.
2. **Disk-Spooling Threshold**: In `application.properties`, `spring.servlet.multipart.file-size-threshold=10MB` spools payloads exceeding 10 MB directly to temporary disk storage instead of JVM heap RAM.
3. **No Database BLOBs**: The database entity (`ImageRecord`) stores only metadata (dimensions, execution time, timestamp) and the server disk path (`processed_file_path`). Raw binary files are stored in `./processed-images/`.
4. **64 KB Chunked Streaming Response**: The `/api/images/download/{id}` endpoint uses Spring's `StreamingResponseBody` to stream processed files to the client in small 64 KB buffers, keeping server RAM usage under a few megabytes regardless of image size.
5. **Stream Reassembly for Chunks**: When large files arrive in pieces via `/upload-chunk`, they are reassembled into an `InputStream` using `SequenceInputStream` without buffering all chunks in memory simultaneously.

---

## 5. REST API Specifications

### `POST /api/images/process`
Processes a single image file synchronously.
- **Parameters**: `file` (Multipart), `filters` (e.g. `sharpen,vignette,cool`), `mode` (`PARALLEL` or `SEQUENTIAL`), `threads` (`int`).
- **Response**: JSON with processing time in ms, dimensions, pipeline labels, and download URL.

### `POST /api/images/process-async`
Submits an image for non-blocking asynchronous processing.
- **Response**: HTTP 202 Accepted with a status tracking link.

### `POST /api/images/process-batch`
Processes multiple images concurrently using the `batchExecutorService`.
- **Response**: JSON with aggregate batch execution time and individual file results.

### `POST /api/images/upload-chunk`
Receives partitioned slices of large files.
- **Parameters**: `chunk` (Multipart), `uploadId` (UUID), `chunkIndex` (int), `totalChunks` (int).

### `GET /api/images/download/{id}`
Streams the final processed image from disk in 64 KB blocks with appropriate MIME headers (`image/png`, `image/jpeg`).

### `GET /api/images/history`
Returns the 50 most recent processing jobs from the database with performance metrics.

---

## 6. How to Run the Backend

```bash
# 1. Navigate to the backend directory
cd backend

# 2. Compile and run unit tests
./mvnw test

# 3. Launch Spring Boot application
./mvnw spring-boot:run
```
The server will start at `http://localhost:8080` with H2 Console at `http://localhost:8080/h2-console`.
