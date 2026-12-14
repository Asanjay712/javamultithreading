# 🌐 Frontend Architecture & Technical Documentation

---

## 1. Overview & Technology Stack

The frontend is a modern, high-performance, reactive Single Page Application (SPA) designed to handle image uploading, multi-stage filter pipeline construction, live visual comparisons, concurrent batch processing, and real-time performance benchmarking between sequential and multithreaded execution.

```
┌────────────────────────────────────────────────────────────────────────┐
│                              FRONTEND UI                               │
│  React 19  •  TypeScript  •  Vite  •  Lucide Icons  •  Vanilla CSS DS  │
└──────────────────────────────────┬─────────────────────────────────────┘
                                   │
       ┌───────────────────────────┼────────────────────────────┐
       ▼                           ▼                            ▼
┌──────────────┐         ┌───────────────────┐        ┌──────────────────┐
│ Queue & Run  │         │ Benchmark/Compare │        │ Database History │
│ • Multi-file │         │ • Side-by-Side    │        │ • Real-time log  │
│ • Pipelines  │         │ • Split Slider    │        │ • Latency stats  │
│ • Chunking   │         │ • Speedup metrics │        │ • Direct preview │
└──────┬───────┘         └─────────┬─────────┘        └─────────┬────────┘
       │                           │                            │
       └───────────────────────────┼────────────────────────────┘
                                   ▼
             REST API Calls / Chunked Streaming (Port 8080)
```

### Core Technologies

| Technology | Version | Purpose in Project |
| :--- | :--- | :--- |
| **React** | `19.2.8` | Declarative UI component tree, state synchronization, memoized performance calculations, and reactive event flows. |
| **TypeScript** | `~6.0.2` | Strict type safety for image records, filter definitions, HTTP responses, upload progress, and state management. |
| **Vite** | `^8.2.0` | Ultra-fast build tool and Hot Module Replacement (HMR) dev server with instant compilation. |
| **Lucide React** | `^1.32.0` | Modern, clean vector iconography for metrics, controls, file actions, and status indicators. |
| **Vanilla CSS Design System** | Modern CSS3 | Custom dark glassmorphism aesthetic, custom properties (CSS variables), responsive grids, fluid typography, and hardware-accelerated animations. |
| **HTML5 File & Stream APIs** | Native Browser | Drag-and-drop file ingestion, `File.slice()` chunking, `URL.createObjectURL` object lifecycle management, and `AbortController` cancellation. |

---

## 2. Key Modules & Functional Components

### A. Filter Pipeline Picker (`FilterPipelinePicker`)
- **Multi-Filter Chaining**: Allows users to build an ordered pipeline (e.g., `Sharpen ➔ Grayscale ➔ Vignette ➔ Cool Tone`).
- **Category Classification**: 12 distinct filters organized into 6 semantic categories:
  - **Blur / Smooth**: Gaussian Blur (7×7 kernel)
  - **Sharpen**: Unsharp Mask Laplacian
  - **Color**: Grayscale (Rec.709), Sepia, Invert
  - **Artistic**: Sobel Edge Detect, 3D Emboss, Radial Vignette
  - **Tone Grading**: Warm Tone (golden-hour), Cool Tone (cinematic)
  - **Adjustment**: Brightness (+40), Contrast (1.4× stretch)
- **Interactive Pipeline Strip**: Displays live breadcrumb chips showing the sequential chain of applied filters with one-click removal and category-matched color coding.

### B. Upload & Processing Engine
The frontend supports two distinct upload and processing strategies:
1. **Concurrent Client-Side Dispatch**: Sends multiple individual HTTP requests concurrently, controlled by a user-configurable concurrency slider (`1` to `16` concurrent requests).
2. **Atomic Batch Dispatch**: Bundles all files into a single `multipart/form-data` payload sent to `/api/images/process-batch` for server-side thread pool distribution.
3. **10 MB Chunked Upload Protocol**: Automatically activated when handling large files (>10 MB) or manual chunking. Uses `File.slice(start, end)` to upload files in discrete parts with an `uploadId`, track per-chunk progress, and trigger automatic server-side reassembly.

### C. Live Split Comparison Slider
- **Interactive Visual Comparison**: Renders the original/sequential image and the processed/parallel image layered over each other.
- **Hardware-Accelerated Tracking**: Uses mouse and touch drag listeners coupled with `requestAnimationFrame` (RAF) for smooth 60fps divider movement without DOM lag.
- **Divider Percentage Math**: Dynamically updates CSS `clip-path` / container width to reveal differences instantly.

### D. Benchmark & Speedup Analysis Suite
- **Side-by-Side Dual Run**: Dispatches identical images through both **Sequential (1 Thread)** and **Parallel (ForkJoinPool)** modes.
- **Speedup Calculation**: Computes exact execution times ($T_{seq}$, $T_{par}$) and calculates the real acceleration ratio:
  $$\text{Speedup Factor} = \frac{T_{\text{sequential}}}{T_{\text{parallel}}}$$
- **Aggregate Metrics**: Calculates average speedup across multiple images, total megabytes processed, and latency reduction percentages.

### E. Persistent Database History Table
- Periodically polls and fetches the latest 50 processed image records from `/api/images/history`.
- Displays filename, dimensions, filter pipeline label, concurrency mode, thread count, processing time in milliseconds, timestamp, and instant full-resolution preview/download links.

---

## 3. Detailed Data Structures & Type Contracts

```typescript
// Queue Item State
interface FileRecord {
  id: string;
  file: File;
  name: string;
  thumbnail: string;
  status: 'pending' | 'uploading' | 'processing' | 'completed' | 'failed';
  progress: number;
  uploadTimeMs: number;
  processingTimeMs: number;
  originalSize: number;
  processedSize: number;
  processedUrl: string;
  error?: string;
  width?: number;
  height?: number;
  sequentialTimeMs?: number;
  parallelTimeMs?: number;
}

// Benchmark Item State
interface CompareFileRecord {
  id: string;
  file: File;
  name: string;
  thumbnail: string;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  progress: number;
  sequentialTimeMs?: number;
  parallelTimeMs?: number;
  sequentialImageUrl?: string;
  parallelImageUrl?: string;
  sequentialSize?: number;
  parallelSize?: number;
  width?: number;
  height?: number;
  error?: string;
}

// History DB Record
interface HistoryItem {
  id: number;
  name: string;
  contentType: string;
  size: number;
  processingTimeMs: number;
  filterApplied: string;
  threadCount: number;
  concurrencyMode: string;
  createdAt: string;
}
```

---

## 4. Frontend Large-File & Memory Optimizations

1. **Blob URL Lifecycle Management**: When thumbnails or preview images are created via `URL.createObjectURL(file)`, they allocate browser memory pointers. When files are deleted or cleared, the frontend explicitly calls `URL.revokeObjectURL(url)` to prevent memory leaks in long sessions.
2. **Zero Base64 Transfer**: The frontend never receives base64-encoded strings for processed images. Instead, the backend returns streaming URL endpoints (`/api/images/download/{id}`), allowing the browser to load image rasters directly into native memory.
3. **Chunked Slicing**: Large multi-hundred megabyte images are divided into 10 MB blobs using native browser binary slicing without creating heap duplicates in JavaScript.
4. **React Rendering Optimization**: Heavy components (like the filter picker) are wrapped in `React.memo`, and complex aggregations (average latency, speedup metrics) are memoized with `useMemo` to prevent unnecessary re-renders during active uploads.

---

## 5. How to Run the Frontend

```bash
# 1. Navigate to the frontend directory
cd frontend

# 2. Install dependencies
npm install

# 3. Start development server with Hot Module Replacement
npm run dev

# 4. Build optimized production bundle
npm run build
```
The application will be accessible at `http://localhost:5173`.
