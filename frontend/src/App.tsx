import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  Upload, Settings, Play, History, Trash2, Sliders,
  Gauge, Clock, Zap, Layers, Database, BarChart3, X
} from 'lucide-react';

// ─── Types ─────────────────────────────────────────────────────────────────────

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



// ─── Filter Definitions ────────────────────────────────────────────────────────

interface FilterDef {
  id: string;
  label: string;
  category: 'blur' | 'sharpen' | 'color' | 'artistic' | 'tone' | 'adjust';
  description: string;
  emoji: string;
}

const FILTERS: FilterDef[] = [
  { id: 'blur',       label: 'Gaussian Blur',    category: 'blur',     emoji: '💧', description: '7×7 kernel — smooth, heavy blur across all pixels' },
  { id: 'sharpen',    label: 'Sharpen',          category: 'sharpen',  emoji: '✨', description: 'Unsharp mask — pops edges and fine details' },
  { id: 'edge',       label: 'Edge Detect',      category: 'artistic', emoji: '🔬', description: 'Sobel operator — extracts dramatic edge outlines' },
  { id: 'emboss',     label: 'Emboss',           category: 'artistic', emoji: '🗿', description: '3D raised-relief effect via directional convolution' },
  { id: 'grayscale',  label: 'Grayscale',        category: 'color',    emoji: '🎞️', description: 'Rec.709 luminance-accurate monochrome conversion' },
  { id: 'sepia',      label: 'Sepia',            category: 'color',    emoji: '📷', description: 'Film-accurate warm vintage tone matrix' },
  { id: 'invert',     label: 'Invert',           category: 'color',    emoji: '🔄', description: 'Negates all RGB channels (255 − value)' },
  { id: 'warm',       label: 'Warm Tone',        category: 'tone',     emoji: '🌅', description: 'Boosts reds & yellows — golden-hour grade' },
  { id: 'cool',       label: 'Cool Tone',        category: 'tone',     emoji: '🧊', description: 'Boosts blues — cinematic cool grade' },
  { id: 'brightness', label: 'Brightness +',     category: 'adjust',   emoji: '☀️', description: 'Raises exposure by +40 across all channels' },
  { id: 'contrast',   label: 'Contrast +',       category: 'adjust',   emoji: '⚡', description: '1.4× contrast stretch around mid-grey' },
  { id: 'vignette',   label: 'Vignette',         category: 'artistic', emoji: '🌑', description: 'Cubic radial darkening from center outward' },
];

const CATEGORY_LABELS: Record<string, string> = {
  blur: 'Blur / Smooth', sharpen: 'Sharpen', color: 'Color',
  artistic: 'Artistic', tone: 'Tone Grading', adjust: 'Adjust',
};

const CAT_COLORS: Record<string, string> = {
  blur: 'var(--cat-blur)', sharpen: 'var(--cat-sharpen)', color: 'var(--cat-color)',
  artistic: 'var(--cat-artistic)', tone: 'var(--cat-tone)', adjust: 'var(--cat-adjust)',
};

// ─── Helpers ───────────────────────────────────────────────────────────────────

function generateId(): string {
  return Math.random().toString(36).substring(2, 9) + Date.now().toString(36);
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function formatTimeWithMs(ms: number): { formatted: string; rawMs: string } {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const hundredths = Math.floor((ms % 1000) / 10);
  const formatted = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
  const rawMs = `${ms.toLocaleString()} ms`;
  return { formatted, rawMs };
}

function pipelineToParam(pipeline: string[]): string {
  return pipeline.join(',');
}

/** Files larger than this threshold are uploaded in chunks instead of all at once. */
const CHUNK_SIZE = 10 * 1024 * 1024; // 10 MB per chunk
const LARGE_FILE_THRESHOLD = 200 * 1024 * 1024; // 200 MB — cap concurrency for these

/**
 * Upload a file in CHUNK_SIZE pieces.
 * Returns the server response for the final (reassembly) chunk.
 */
async function chunkedUploadFile(
  file: File,
  formParams: { filters: string; mode: string; threads: string },
  onProgress: (pct: number) => void,
  signal?: AbortSignal,
): Promise<any> {
  const uploadId = generateId();
  const totalChunks = Math.ceil(file.size / CHUNK_SIZE);

  for (let i = 0; i < totalChunks; i++) {
    if (signal?.aborted) throw new Error('Upload cancelled');
    const start = i * CHUNK_SIZE;
    const end   = Math.min(start + CHUNK_SIZE, file.size);
    const blob  = file.slice(start, end);

    const fd = new FormData();
    fd.append('chunk',       blob, file.name);
    fd.append('uploadId',    uploadId);
    fd.append('chunkIndex',  String(i));
    fd.append('totalChunks', String(totalChunks));
    fd.append('fileName',    file.name);
    fd.append('contentType', file.type || 'image/png');
    fd.append('filters',     formParams.filters);
    fd.append('mode',        formParams.mode);
    fd.append('threads',     formParams.threads);

    const res = await fetch('http://localhost:8080/api/images/upload-chunk', {
      method: 'POST', body: fd, signal,
    });

    if (!res.ok) {
      const err = await res.text();
      throw new Error(`Chunk ${i} failed (${res.status}): ${err}`);
    }

    const pct = Math.round(((i + 1) / totalChunks) * 95);
    onProgress(pct);

    if (i === totalChunks - 1) {
      return res.json();
    }
  }
  throw new Error('No response from final chunk');
}

// ─── Filter Pipeline Picker Component ─────────────────────────────────────────

const FilterPipelinePicker = React.memo(function FilterPipelinePicker({
  pipeline,
  onToggle,
  onRemove,
  disabled,
}: {
  pipeline: string[];
  onToggle: (id: string) => void;
  onRemove: (id: string) => void;
  disabled: boolean;
}) {
  const categories = useMemo(() => {
    const map: Record<string, FilterDef[]> = {};
    for (const f of FILTERS) {
      if (!map[f.category]) map[f.category] = [];
      map[f.category].push(f);
    }
    return map;
  }, []);

  return (
    <div>
      {/* Active Pipeline Strip */}
      <div className={`pipeline-strip ${pipeline.length === 0 ? 'empty' : ''}`}>
        {pipeline.length === 0
          ? <span>No filters selected — click below to build your pipeline</span>
          : pipeline.map((id, i) => {
              const def = FILTERS.find(f => f.id === id)!;
              return (
                <React.Fragment key={id}>
                  {i > 0 && <span className="pipeline-arrow">→</span>}
                  <span
                    className="pipeline-chip"
                    style={{ background: CAT_COLORS[def.category] }}
                  >
                    <span>{def.emoji}</span>
                    <span>{def.label}</span>
                    {!disabled && (
                      <button
                        className="pipeline-chip-remove"
                        onClick={() => onRemove(id)}
                        aria-label={`Remove ${def.label}`}
                        title="Remove"
                      >×</button>
                    )}
                  </span>
                </React.Fragment>
              );
            })
        }
      </div>

      {/* Filter Picker grid grouped by category */}
      {Object.entries(categories).map(([cat, filters]) => (
        <div key={cat}>
          <div className="filter-section-label">{CATEGORY_LABELS[cat]}</div>
          <div className="filter-picker">
            {filters.map(f => {
              const selected = pipeline.includes(f.id);
              return (
                <button
                  key={f.id}
                  className={`filter-chip cat-${f.category} ${selected ? 'selected' : ''} ${disabled ? 'disabled' : ''}`}
                  onClick={() => !disabled && onToggle(f.id)}
                  title={f.description}
                  aria-pressed={selected}
                  type="button"
                >
                  <span className="filter-chip-dot" />
                  <span>{f.emoji} {f.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      ))}

      {pipeline.length > 0 && (
        <p className="form-hint" style={{ marginTop: '0.5rem' }}>
          {pipeline.length} filter{pipeline.length > 1 ? 's' : ''} in pipeline · Applied left→right sequentially
        </p>
      )}
    </div>
  );
});

// ─── Main App ──────────────────────────────────────────────────────────────────

export default function App() {
  const [activeTab, setActiveTab] = useState<'queue' | 'compare'>('queue');

  // Queue pipeline state
  const [pipeline, setPipeline] = useState<string[]>(['blur']);
  const [mode, setMode] = useState<'SEQUENTIAL' | 'PARALLEL'>('PARALLEL');
  const [threads, setThreads] = useState<number>(4);
  const [concurrency, setConcurrency] = useState<number>(4);
  const [uploadMethod, setUploadMethod] = useState<'concurrent' | 'batch'>('concurrent');

  // Queue file state
  const [files, setFiles] = useState<FileRecord[]>([]);
  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [dragActive, setDragActive] = useState<boolean>(false);

  // Slider
  const [activeCompareId, setActiveCompareId] = useState<string | null>(null);
  const [sliderPosition, setSliderPosition] = useState<number>(50);
  const compareContainerRef = useRef<HTMLDivElement>(null);
  const isDraggingSlider = useRef<boolean>(false);
  const rafRef = useRef<number | null>(null);

  // History
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState<boolean>(true);

  // Tab 2: Traditional (Sequential 1-Core) state
  const [traditionalFiles, setTraditionalFiles] = useState<FileRecord[]>([]);
  const [activeTraditionalId, setActiveTraditionalId] = useState<string | null>(null);
  const [traditionalPipeline, setTraditionalPipeline] = useState<string[]>(['blur']);
  const [isTraditionalRunning, setIsTraditionalRunning] = useState<boolean>(false);
  const [traditionalDragActive, setTraditionalDragActive] = useState<boolean>(false);
  const [traditionalTimerStart, setTraditionalTimerStart] = useState<number | null>(null);
  const [traditionalElapsedMs, setTraditionalElapsedMs] = useState<number>(0);

  // Live Batch Queue Timer
  const [queueTimerStart, setQueueTimerStart] = useState<number | null>(null);
  const [queueElapsedMs, setQueueElapsedMs] = useState<number>(0);
  const [isQueueTimerRunning, setIsQueueTimerRunning] = useState<boolean>(false);

  // Live Queue Stopwatch (60fps ultra-smooth)
  useEffect(() => {
    let frameId: number;
    const tick = () => {
      if (isQueueTimerRunning && queueTimerStart) {
        setQueueElapsedMs(Math.round(performance.now() - queueTimerStart));
        frameId = requestAnimationFrame(tick);
      }
    };
    if (isQueueTimerRunning && queueTimerStart) {
      frameId = requestAnimationFrame(tick);
    }
    return () => {
      if (frameId) cancelAnimationFrame(frameId);
    };
  }, [isQueueTimerRunning, queueTimerStart]);

  // Live Traditional Stopwatch (60fps ultra-smooth)
  useEffect(() => {
    let frameId: number;
    const tick = () => {
      if (isTraditionalRunning && traditionalTimerStart) {
        setTraditionalElapsedMs(Math.round(performance.now() - traditionalTimerStart));
        frameId = requestAnimationFrame(tick);
      }
    };
    if (isTraditionalRunning && traditionalTimerStart) {
      frameId = requestAnimationFrame(tick);
    }
    return () => {
      if (frameId) cancelAnimationFrame(frameId);
    };
  }, [isTraditionalRunning, traditionalTimerStart]);

  // ── Pipeline toggle ────────────────────────────────────────────────────────

  const toggleFilter = useCallback((id: string) => {
    setPipeline(prev =>
      prev.includes(id)
        ? prev.filter(f => f !== id)
        : [...prev, id]
    );
  }, []);

  const removeFilter = useCallback((id: string) => {
    setPipeline(prev => prev.filter(f => f !== id));
  }, []);

  const toggleTraditionalFilter = useCallback((id: string) => {
    setTraditionalPipeline(prev =>
      prev.includes(id)
        ? prev.filter(f => f !== id)
        : [...prev, id]
    );
  }, []);

  const removeTraditionalFilter = useCallback((id: string) => {
    setTraditionalPipeline(prev => prev.filter(f => f !== id));
  }, []);

  // ── History ────────────────────────────────────────────────────────────────

  const fetchHistory = useCallback(async () => {
    try {
      const res = await fetch('http://localhost:8080/api/images/history');
      if (res.ok) setHistory(await res.json());
    } catch (e) {
      console.warn('Failed to fetch history:', e);
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => { fetchHistory(); }, [fetchHistory]);

  // ── Memoized computed ──────────────────────────────────────────────────────

  const completedFiles = useMemo(() => files.filter(f => f.status === 'completed'), [files]);

  const queueStats = useMemo(() => {
    const totalOriginalSize = completedFiles.reduce((a, f) => a + f.originalSize, 0);
    const totalTime = completedFiles.reduce((a, f) => a + f.processingTimeMs, 0);
    return {
      totalOriginalSize,
      averageTime: completedFiles.length > 0 ? Math.round(totalTime / completedFiles.length) : 0,
    };
  }, [completedFiles]);

  const activeImage = useMemo(
    () => files.find(f => f.id === activeCompareId && f.status === 'completed'),
    [files, activeCompareId]
  );

  const benchmarkSpeedup = useMemo(() => {
    if (!activeImage?.sequentialTimeMs || !activeImage?.parallelTimeMs) return null;
    return (activeImage.sequentialTimeMs / activeImage.parallelTimeMs).toFixed(2);
  }, [activeImage]);

  const completedTraditionalFiles = useMemo(() => traditionalFiles.filter(f => f.status === 'completed'), [traditionalFiles]);

  const traditionalStats = useMemo(() => {
    const done = completedTraditionalFiles;
    if (!done.length) return null;
    const totalSize = done.reduce((a, f) => a + f.originalSize, 0);
    const avgTime = Math.round(done.reduce((a, f) => a + f.processingTimeMs, 0) / done.length);
    return { count: done.length, total: traditionalFiles.length, totalSize, avgTime };
  }, [completedTraditionalFiles, traditionalFiles]);

  const activeTraditionalImage = useMemo(
    () => traditionalFiles.find(f => f.id === activeTraditionalId && f.status === 'completed'),
    [traditionalFiles, activeTraditionalId]
  );

  const updateFile = useCallback((id: string, u: Partial<FileRecord>) => {
    setFiles(prev => prev.map(f => f.id === id ? { ...f, ...u } : f));
  }, []);

  const updateTraditionalFile = useCallback((id: string, u: Partial<FileRecord>) => {
    setTraditionalFiles(prev => prev.map(f => f.id === id ? { ...f, ...u } : f));
  }, []);

  // ── Drag & Drop — Queue ────────────────────────────────────────────────────

  const handleDrag = useCallback((e: React.DragEvent) => {
    e.preventDefault(); e.stopPropagation();
    setDragActive(e.type === 'dragenter' || e.type === 'dragover');
  }, []);

  const addFiles = useCallback((fileList: FileList) => {
    const newFiles: FileRecord[] = [];
    for (let i = 0; i < fileList.length; i++) {
      const f = fileList[i];
      if (!f.type.startsWith('image/')) continue;
      newFiles.push({
        id: generateId(), file: f, name: f.name,
        thumbnail: URL.createObjectURL(f),
        status: 'pending', progress: 0,
        uploadTimeMs: 0, processingTimeMs: 0,
        originalSize: f.size, processedSize: 0, processedUrl: ''
      });
    }
    setFiles(prev => [...prev, ...newFiles]);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault(); e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files?.[0]) addFiles(e.dataTransfer.files);
  }, [addFiles]);

  const handleFileChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files?.[0]) addFiles(e.target.files);
    e.target.value = '';
  }, [addFiles]);

  const removeFile = useCallback((id: string) => {
    setFiles(prev => { const f = prev.find(x => x.id === id); if (f) URL.revokeObjectURL(f.thumbnail); return prev.filter(x => x.id !== id); });
    setActiveCompareId(c => c === id ? null : c);
  }, []);

  const clearFiles = useCallback(() => {
    setFiles(prev => { prev.forEach(f => URL.revokeObjectURL(f.thumbnail)); return []; });
    setActiveCompareId(null);
  }, []);

  // ── Drag & Drop — Traditional (Tab 2) ──────────────────────────────────

  const handleTraditionalDrag = useCallback((e: React.DragEvent) => {
    e.preventDefault(); e.stopPropagation();
    setTraditionalDragActive(e.type === 'dragenter' || e.type === 'dragover');
  }, []);

  const addTraditionalFiles = useCallback((fileList: FileList) => {
    const newFiles: FileRecord[] = [];
    for (let i = 0; i < fileList.length; i++) {
      const f = fileList[i];
      if (!f.type.startsWith('image/')) continue;
      newFiles.push({
        id: generateId(), file: f, name: f.name,
        thumbnail: URL.createObjectURL(f),
        status: 'pending', progress: 0,
        uploadTimeMs: 0, processingTimeMs: 0,
        originalSize: f.size, processedSize: 0, processedUrl: ''
      });
    }
    setTraditionalFiles(prev => [...prev, ...newFiles]);
    if (newFiles.length > 0) setActiveTraditionalId(c => c === null ? newFiles[0].id : c);
  }, []);

  const handleTraditionalDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault(); e.stopPropagation();
    setTraditionalDragActive(false);
    if (e.dataTransfer.files?.[0]) addTraditionalFiles(e.dataTransfer.files);
  }, [addTraditionalFiles]);

  const handleTraditionalFileChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files?.[0]) addTraditionalFiles(e.target.files);
    e.target.value = '';
  }, [addTraditionalFiles]);

  const removeTraditionalFile = useCallback((id: string) => {
    setTraditionalFiles(prev => { const f = prev.find(x => x.id === id); if (f) URL.revokeObjectURL(f.thumbnail); return prev.filter(x => x.id !== id); });
    setActiveTraditionalId(c => c === id ? null : c);
  }, []);

  const clearTraditionalFiles = useCallback(() => {
    setTraditionalFiles(prev => { prev.forEach(f => URL.revokeObjectURL(f.thumbnail)); return []; });
    setActiveTraditionalId(null);
  }, []);

  // ── Processing ─────────────────────────────────────────────────────────────

  const processSingleFile = useCallback((fileRecord: FileRecord, overrideMode?: 'SEQUENTIAL' | 'PARALLEL'): Promise<void> => {
    return new Promise((resolve) => {
      const selectedMode = overrideMode || mode;
      const filtersParam = pipelineToParam(pipeline.length > 0 ? pipeline : ['blur']);
      updateFile(fileRecord.id, { status: 'uploading', progress: 0, error: undefined });
      const t0 = performance.now();

      // ── Large file: use chunked upload ────────────────────────────────────
      if (fileRecord.file.size > CHUNK_SIZE) {
        updateFile(fileRecord.id, { status: 'uploading', progress: 1 });
        chunkedUploadFile(
          fileRecord.file,
          { filters: filtersParam, mode: selectedMode, threads: threads.toString() },
          (pct) => updateFile(fileRecord.id, { progress: pct }),
        )
          .then(r => {
            // Server returns a download URL, not Base64 — safe for any file size
            const downloadUrl = r.processedImage?.startsWith('http')
              ? r.processedImage
              : `http://localhost:8080${r.processedImage}`;
            updateFile(fileRecord.id, {
              status: 'completed', progress: 100,
              uploadTimeMs: Math.max(0, Math.round(performance.now() - t0) - (r.processingTimeMs || 0)),
              processingTimeMs: r.processingTimeMs || 0,
              originalSize: r.originalSize || fileRecord.file.size,
              processedSize: r.processedSize || 0,
              processedUrl: downloadUrl,
              width: r.width, height: r.height,
            });
            setActiveCompareId(c => c === null ? fileRecord.id : c);
          })
          .catch(e => updateFile(fileRecord.id, { status: 'failed', error: e.message }))
          .finally(() => resolve());
        return;
      }

      // ── Small file: regular XHR upload ────────────────────────────────────
      const xhr = new XMLHttpRequest();
      const fd = new FormData();
      fd.append('file', fileRecord.file);
      fd.append('filters', filtersParam);
      fd.append('mode', selectedMode);
      fd.append('threads', threads.toString());

      xhr.upload.addEventListener('progress', e => {
        if (e.lengthComputable) updateFile(fileRecord.id, { progress: Math.round((e.loaded / e.total) * 90) });
      });
      xhr.upload.addEventListener('load', () => updateFile(fileRecord.id, { status: 'processing', progress: 90 }));
      xhr.addEventListener('load', () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            const r = JSON.parse(xhr.responseText);
            // Use server download URL — never store Base64 in state
            const downloadUrl = r.processedImage?.startsWith('http')
              ? r.processedImage
              : `http://localhost:8080${r.processedImage}`;
            updateFile(fileRecord.id, {
              status: 'completed', progress: 100,
              uploadTimeMs: Math.max(0, Math.round(performance.now() - t0) - (r.processingTimeMs || 0)),
              processingTimeMs: r.processingTimeMs || 0,
              originalSize: r.originalSize || fileRecord.file.size,
              processedSize: r.processedSize || 0,
              processedUrl: downloadUrl,
              width: r.width, height: r.height,
            });
            setActiveCompareId(c => c === null ? fileRecord.id : c);
          } catch { updateFile(fileRecord.id, { status: 'failed', error: 'Parse error' }); }
        } else { updateFile(fileRecord.id, { status: 'failed', error: `Server ${xhr.status}` }); }
        resolve();
      });
      xhr.addEventListener('error', () => { updateFile(fileRecord.id, { status: 'failed', error: 'Network error' }); resolve(); });
      xhr.open('POST', 'http://localhost:8080/api/images/process');
      xhr.send(fd);
    });
  }, [mode, pipeline, threads, updateFile]);

  const runConcurrentUploads = useCallback(async (pending: FileRecord[]) => {
    const tStart = performance.now();
    setQueueTimerStart(tStart);
    setQueueElapsedMs(0);
    setIsQueueTimerRunning(true);
    setIsUploading(true);

    const queue = [...pending];
    // Cap concurrency for large files to avoid saturating the network and the server
    const hasLargeFiles = pending.some(f => f.file.size >= LARGE_FILE_THRESHOLD);
    const effectiveConcurrency = hasLargeFiles ? Math.min(concurrency, 2) : concurrency;
    const worker = async () => { while (queue.length > 0) { const n = queue.shift(); if (n) await processSingleFile(n); } };
    await Promise.all(Array.from({ length: Math.min(effectiveConcurrency, pending.length) }, worker));

    setIsUploading(false);
    setIsQueueTimerRunning(false);
    setQueueElapsedMs(Math.round(performance.now() - tStart));
    fetchHistory();
  }, [concurrency, processSingleFile, fetchHistory]);

  const runServerBatchUpload = useCallback(async (pending: FileRecord[]) => {
    const tStart = performance.now();
    setQueueTimerStart(tStart);
    setQueueElapsedMs(0);
    setIsQueueTimerRunning(true);
    setIsUploading(true);
    pending.forEach(f => updateFile(f.id, { status: 'uploading', progress: 10 }));

    // For very large files in batch mode, fall back to concurrent chunked upload
    // because a single multipart with multiple 1 GB+ files is too risky.
    const hasVeryLargeFiles = pending.some(f => f.file.size > 500 * 1024 * 1024);
    if (hasVeryLargeFiles) {
      // Sequentially chunked-upload each file
      for (const f of pending) {
        await processSingleFile(f);
      }
      setIsUploading(false);
      setIsQueueTimerRunning(false);
      setQueueElapsedMs(Math.round(performance.now() - tStart));
      fetchHistory();
      return;
    }

    const xhr = new XMLHttpRequest();
    const fd = new FormData();
    pending.forEach(f => fd.append('files', f.file));
    fd.append('filters', pipelineToParam(pipeline.length > 0 ? pipeline : ['blur']));
    fd.append('mode', mode);
    fd.append('threads', threads.toString());

    xhr.upload.addEventListener('progress', e => {
      if (e.lengthComputable) { const p = Math.round((e.loaded / e.total) * 90); pending.forEach(f => updateFile(f.id, { progress: Math.max(10, p) })); }
    });
    xhr.upload.addEventListener('load', () => pending.forEach(f => updateFile(f.id, { status: 'processing', progress: 90 })));
    xhr.addEventListener('load', () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const res = JSON.parse(xhr.responseText);
          const map = new Map<string, any>(res.results.map((r: any) => [r.name, r]));
          pending.forEach(f => {
            const r = map.get(f.name);
            if (r) {
              const downloadUrl = r.processedImage?.startsWith('http')
                ? r.processedImage : `http://localhost:8080${r.processedImage}`;
              updateFile(f.id, { status: 'completed', progress: 100, processingTimeMs: r.processingTimeMs, originalSize: r.originalSize, processedSize: r.processedSize, processedUrl: downloadUrl, width: r.width, height: r.height });
            } else { updateFile(f.id, { status: 'failed', error: 'Missing result' }); }
          });
          if (pending.length > 0) setActiveCompareId(pending[0].id);
        } catch { pending.forEach(f => updateFile(f.id, { status: 'failed', error: 'Parse error' })); }
      } else { pending.forEach(f => updateFile(f.id, { status: 'failed', error: `Batch ${xhr.status}` })); }
      setIsUploading(false);
      setIsQueueTimerRunning(false);
      setQueueElapsedMs(Math.round(performance.now() - tStart));
      fetchHistory();
    });
    xhr.addEventListener('error', () => {
      pending.forEach(f => updateFile(f.id, { status: 'failed', error: 'Network error' }));
      setIsUploading(false);
      setIsQueueTimerRunning(false);
      setQueueElapsedMs(Math.round(performance.now() - tStart));
    });
    xhr.open('POST', 'http://localhost:8080/api/images/process-batch');
    xhr.send(fd);
  }, [pipeline, mode, threads, updateFile, fetchHistory, processSingleFile]);

  const handleStartProcessing = useCallback(() => {
    const pending = files.filter(f => f.status === 'pending' || f.status === 'failed');
    if (!pending.length) return;
    if (uploadMethod === 'concurrent') runConcurrentUploads(pending);
    else runServerBatchUpload(pending);
  }, [files, uploadMethod, runConcurrentUploads, runServerBatchUpload]);

  // ── Per-file benchmark (Queue tab) ────────────────────────────────────────

  const handleBenchmarkFile = useCallback(async (id: string) => {
    const target = files.find(f => f.id === id);
    if (!target || isUploading) return;
    setIsUploading(true);
    updateFile(id, { status: 'uploading', progress: 0, sequentialTimeMs: undefined, parallelTimeMs: undefined });

    const filtersParam = pipelineToParam(pipeline.length > 0 ? pipeline : ['blur']);

    const req = (modeType: 'SEQUENTIAL' | 'PARALLEL'): Promise<number> =>
      new Promise((res, rej) => {
        const xhr = new XMLHttpRequest();
        const fd = new FormData();
        fd.append('file', target.file); fd.append('filters', filtersParam);
        fd.append('mode', modeType); fd.append('threads', threads.toString());
        xhr.addEventListener('load', () => {
          if (xhr.status >= 200 && xhr.status < 300) res(JSON.parse(xhr.responseText).processingTimeMs);
          else rej(new Error(`${xhr.status}`));
        });
        xhr.addEventListener('error', () => rej(new Error('Network error')));
        xhr.open('POST', 'http://localhost:8080/api/images/process'); xhr.send(fd);
      });

    try {
      updateFile(id, { status: 'processing', progress: 20 });
      const seqTime = await req('SEQUENTIAL');
      updateFile(id, { progress: 60, sequentialTimeMs: seqTime });
      const parTime = await req('PARALLEL');

      const xhr = new XMLHttpRequest();
      const fd = new FormData();
      fd.append('file', target.file); fd.append('filters', filtersParam);
      fd.append('mode', 'PARALLEL'); fd.append('threads', threads.toString());
      xhr.addEventListener('load', () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          const d = JSON.parse(xhr.responseText);
          updateFile(id, { status: 'completed', progress: 100, sequentialTimeMs: seqTime, parallelTimeMs: parTime, processingTimeMs: parTime, originalSize: d.originalSize, processedSize: d.processedSize, processedUrl: d.processedImage, width: d.width, height: d.height });
          setActiveCompareId(id);
        }
        setIsUploading(false); fetchHistory();
      });
      xhr.open('POST', 'http://localhost:8080/api/images/process'); xhr.send(fd);
    } catch (e: any) { updateFile(id, { status: 'failed', error: e.message }); setIsUploading(false); }
  }, [files, isUploading, pipeline, threads, updateFile, fetchHistory]);

  // ── Tab 2: Traditional Processing Execution ──────────────────────────────

  const processTraditionalSingleFile = useCallback((fileRecord: FileRecord): Promise<void> => {
    return new Promise((resolve) => {
      const filtersParam = pipelineToParam(traditionalPipeline.length > 0 ? traditionalPipeline : ['blur']);
      updateTraditionalFile(fileRecord.id, { status: 'uploading', progress: 0, error: undefined });
      const t0 = performance.now();

      const xhr = new XMLHttpRequest();
      const fd = new FormData();
      fd.append('file', fileRecord.file);
      fd.append('filters', filtersParam);
      fd.append('mode', 'SEQUENTIAL');
      fd.append('threads', '1');

      xhr.upload.addEventListener('progress', e => {
        if (e.lengthComputable) updateTraditionalFile(fileRecord.id, { progress: Math.round((e.loaded / e.total) * 90) });
      });
      xhr.upload.addEventListener('load', () => updateTraditionalFile(fileRecord.id, { status: 'processing', progress: 90 }));
      xhr.addEventListener('load', () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            const r = JSON.parse(xhr.responseText);
            const downloadUrl = r.processedImage?.startsWith('http')
              ? r.processedImage
              : `http://localhost:8080${r.processedImage}`;
            updateTraditionalFile(fileRecord.id, {
              status: 'completed', progress: 100,
              uploadTimeMs: Math.max(0, Math.round(performance.now() - t0) - (r.processingTimeMs || 0)),
              processingTimeMs: r.processingTimeMs || 0,
              originalSize: r.originalSize || fileRecord.file.size,
              processedSize: r.processedSize || 0,
              processedUrl: downloadUrl,
              width: r.width, height: r.height,
            });
            setActiveTraditionalId(c => c === null ? fileRecord.id : c);
          } catch { updateTraditionalFile(fileRecord.id, { status: 'failed', error: 'Parse error' }); }
        } else { updateTraditionalFile(fileRecord.id, { status: 'failed', error: `Server ${xhr.status}` }); }
        resolve();
      });
      xhr.addEventListener('error', () => { updateTraditionalFile(fileRecord.id, { status: 'failed', error: 'Network error' }); resolve(); });
      xhr.open('POST', 'http://localhost:8080/api/images/process');
      xhr.send(fd);
    });
  }, [traditionalPipeline, updateTraditionalFile]);

  const runTraditionalProcessing = useCallback(async () => {
    const pending = traditionalFiles.filter(f => f.status === 'pending' || f.status === 'failed');
    if (!pending.length) return;
    const tStart = performance.now();
    setTraditionalTimerStart(tStart);
    setTraditionalElapsedMs(0);
    setIsTraditionalRunning(true);

    for (const f of pending) {
      await processTraditionalSingleFile(f);
    }

    setIsTraditionalRunning(false);
    setTraditionalElapsedMs(Math.round(performance.now() - tStart));
    fetchHistory();
  }, [traditionalFiles, processTraditionalSingleFile, fetchHistory]);

  // ── RAF-throttled slider ───────────────────────────────────────────────────

  const handleSliderMove = useCallback((clientX: number) => {
    if (!compareContainerRef.current) return;
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      if (!compareContainerRef.current) return;
      const rect = compareContainerRef.current.getBoundingClientRect();
      setSliderPosition(Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100)));
      rafRef.current = null;
    });
  }, []);

  const handleMouseDown = useCallback(() => { isDraggingSlider.current = true; }, []);

  useEffect(() => {
    const up = () => { isDraggingSlider.current = false; };
    const move = (e: MouseEvent) => { if (isDraggingSlider.current) handleSliderMove(e.clientX); };
    const touch = (e: TouchEvent) => { if (isDraggingSlider.current && e.touches.length > 0) handleSliderMove(e.touches[0].clientX); };
    window.addEventListener('mouseup', up);
    window.addEventListener('mousemove', move);
    window.addEventListener('touchmove', touch, { passive: true });
    return () => {
      window.removeEventListener('mouseup', up);
      window.removeEventListener('mousemove', move);
      window.removeEventListener('touchmove', touch);
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [handleSliderMove]);

  // ── Render ─────────────────────────────────────────────────────────────────

  const pipelineLabel = pipeline.length > 0
    ? pipeline.map(id => FILTERS.find(f => f.id === id)?.label || id).join(' → ')
    : 'None';

  return (
    <div className="app-container">

      {/* Header */}
      <header className="app-header">
        <div className="brand">
          <div className="brand-icon">IP</div>
          <div>
            <h1 className="brand-title">Multi-threaded Image Processor</h1>
            <p className="brand-subtitle">High-Performance Multithreaded Image Filtering</p>
          </div>
        </div>
        <div className="info-banner" style={{ margin: 0 }}>
          <Database size={16} />
          <span>PostgreSQL Active Profile Ready</span>
        </div>
      </header>

      {/* Nav */}
      <nav className="nav-tabs" role="tablist">
        <button role="tab" aria-selected={activeTab === 'queue'} className={`nav-tab-btn ${activeTab === 'queue' ? 'active' : ''}`} onClick={() => setActiveTab('queue')}>
          <Layers size={16} aria-hidden />
          <span>Batch Queue Processor (Concurrent)</span>
        </button>
        <button role="tab" aria-selected={activeTab === 'compare'} className={`nav-tab-btn ${activeTab === 'compare' ? 'active' : ''}`} onClick={() => setActiveTab('compare')}>
          <Clock size={16} aria-hidden />
          <span>Traditional (Sequential 1-Core)</span>
        </button>
      </nav>

      {/* ═══════════════════════ QUEUE TAB ═══════════════════════════════════ */}
      {activeTab === 'queue' && (
        <div className="dashboard-grid tab-content">

          {/* Sidebar */}
          <aside className="glass-card">
            <h2 className="glass-card-title"><Settings size={18} aria-hidden /> Configuration</h2>

            {/* Filter Pipeline */}
            <div className="form-group">
              <label className="form-label">Filter Pipeline</label>
              <FilterPipelinePicker
                pipeline={pipeline}
                onToggle={toggleFilter}
                onRemove={removeFilter}
                disabled={isUploading}
              />
            </div>

            {/* Processing Mode */}
            <div className="form-group">
              <label className="form-label">Backend Processing Mode</label>
              <div className="toggle-group" role="group">
                <button type="button" className={`toggle-btn ${mode === 'SEQUENTIAL' ? 'active' : ''}`} onClick={() => setMode('SEQUENTIAL')} disabled={isUploading}>Sequential (1 Core)</button>
                <button type="button" className={`toggle-btn ${mode === 'PARALLEL' ? 'active' : ''}`} onClick={() => setMode('PARALLEL')} disabled={isUploading}>Parallel (Multi-Thread)</button>
              </div>
            </div>

            {mode === 'PARALLEL' && (
              <div className="form-group">
                <label className="form-label" htmlFor="thread-slider">JVM Thread Pool Size</label>
                <div className="range-slider-container">
                  <input id="thread-slider" type="range" min="2" max="16" value={threads} onChange={e => setThreads(parseInt(e.target.value))} className="range-slider" disabled={isUploading} />
                  <span className="range-value">{threads}</span>
                </div>
                <p className="form-hint">Slices image into {threads} horizontal bands processed concurrently.</p>
              </div>
            )}

            {/* Upload Strategy */}
            <div className="form-group">
              <label className="form-label">Batch Upload Strategy</label>
              <div className="toggle-group" role="group">
                <button type="button" className={`toggle-btn ${uploadMethod === 'concurrent' ? 'active' : ''}`} onClick={() => setUploadMethod('concurrent')} disabled={isUploading}>Frontend Queue</button>
                <button type="button" className={`toggle-btn ${uploadMethod === 'batch' ? 'active' : ''}`} onClick={() => setUploadMethod('batch')} disabled={isUploading}>Server-side Batch</button>
              </div>
              <p className="form-hint">{uploadMethod === 'concurrent' ? 'Fires multiple concurrent HTTP requests from the browser.' : 'Single request; backend handles batch thread spawning.'}</p>
            </div>

            {uploadMethod === 'concurrent' && (
              <div className="form-group">
                <label className="form-label" htmlFor="concurrency-slider">Frontend Concurrent Requests</label>
                <div className="range-slider-container">
                  <input id="concurrency-slider" type="range" min="1" max="8" value={concurrency} onChange={e => setConcurrency(parseInt(e.target.value))} className="range-slider" disabled={isUploading} />
                  <span className="range-value">{concurrency}</span>
                </div>
              </div>
            )}

            <button onClick={handleStartProcessing} disabled={isUploading || !files.length || files.every(f => f.status === 'completed') || pipeline.length === 0} className="btn" style={{ marginTop: '1rem' }}>
              {isUploading
                ? <><div className="spinner" /><span>Processing...</span></>
                : <><Play size={16} aria-hidden /><span>Process Queue ({files.filter(f => f.status === 'pending' || f.status === 'failed').length})</span></>}
            </button>

            {pipeline.length === 0 && (
              <p className="form-hint" style={{ marginTop: '0.5rem', color: 'var(--warning)', textAlign: 'center' }}>
                ⚠ Select at least one filter to process
              </p>
            )}

            {files.length > 0 && (
              <button onClick={clearFiles} disabled={isUploading} className="btn btn-secondary" style={{ marginTop: '0.75rem' }}>
                <Trash2 size={16} aria-hidden /> Reset Workspace
              </button>
            )}
          </aside>

          {/* Main */}
          <main style={{ display: 'flex', flexDirection: 'column', gap: '2rem' }}>

            {/* Live Queue / Traditional Stopwatch Timer Banner */}
            {(isQueueTimerRunning || queueElapsedMs > 0) && (
              <div className={`live-timer-banner ${isQueueTimerRunning ? 'active' : 'completed'}`}>
                <div className="live-timer-header">
                  <div className={`live-timer-dot ${isQueueTimerRunning ? 'pulsing' : 'done'}`} />
                  <div>
                    <div className="live-timer-title">
                      {isQueueTimerRunning
                        ? (mode === 'SEQUENTIAL'
                            ? '🐢 Traditional (Sequential 1-Core) Running'
                            : `⚡ Concurrent Parallel (${threads} Cores) Running`)
                        : (mode === 'SEQUENTIAL'
                            ? '✅ Traditional (Sequential 1-Core) Execution Complete'
                            : `✅ Concurrent Parallel (${threads} Cores) Execution Complete`)}
                    </div>
                    <div className="live-timer-subtitle">
                      {isQueueTimerRunning
                        ? `Live stopwatch measuring ${mode === 'SEQUENTIAL' ? 'traditional single-core execution' : 'multi-threaded pipeline'} from start to end`
                        : `Total wall-clock processing time elapsed`}
                    </div>
                  </div>
                </div>
                <div className="live-timer-display">
                  <span className="live-timer-digits">{formatTimeWithMs(queueElapsedMs).formatted}</span>
                  <span className="live-timer-ms">({formatTimeWithMs(queueElapsedMs).rawMs})</span>
                </div>
              </div>
            )}

            {completedFiles.length > 0 && (
              <section className="stats-container">
                <div className="stat-box"><span className="stat-label">Processed</span><span className="stat-value">{completedFiles.length} / {files.length}</span></div>
                <div className="stat-box"><span className="stat-label">Data Size</span><span className="stat-value">{formatSize(queueStats.totalOriginalSize)}</span></div>
                <div className="stat-box"><span className="stat-label">Avg Latency</span><span className="stat-value highlight">{queueStats.averageTime} ms</span></div>
                <div className="stat-box"><span className="stat-label">Pipeline</span><span className="stat-value" style={{ fontSize: '0.85rem', lineHeight: 1.3 }}>{pipelineLabel}</span></div>
              </section>
            )}

            {/* Upload Zone */}
            <div className="glass-card" style={{ padding: '1rem' }}>
              <div
                className={`upload-zone ${dragActive ? 'dragging' : ''}`}
                onDragEnter={handleDrag} onDragOver={handleDrag} onDragLeave={handleDrag} onDrop={handleDrop}
                onClick={() => document.getElementById('file-upload-input')?.click()}
                role="button" tabIndex={0} aria-label="Upload images"
                onKeyDown={e => e.key === 'Enter' && document.getElementById('file-upload-input')?.click()}
              >
                <input id="file-upload-input" type="file" multiple accept="image/*" onChange={handleFileChange} style={{ display: 'none' }} />
                <Upload className="upload-icon" aria-hidden />
                <div className="upload-text">
                  <h3>Drag & Drop images or click to select</h3>
                  <p>PNG, JPG, JPEG, WebP · Up to <strong>2 GB</strong> per file — large files upload in 10 MB chunks automatically</p>
                </div>
              </div>

              {files.length > 0 && (
                <div className="file-list">
                  {files.map(f => (
                    <div key={f.id} className={`file-item ${activeCompareId === f.id ? 'active' : ''}`}>
                      <div className="file-item-header">
                        <img src={f.thumbnail} alt={f.name} className="file-thumbnail" loading="lazy" />
                        <div className="file-info">
                          <div className="file-name" title={f.name}>{f.name}</div>
                          <div className="file-size">{formatSize(f.originalSize)}</div>
                          <div className={`file-status status-${f.status}`}>
                            {f.status === 'pending'    && <Clock size={12} aria-hidden />}
                            {f.status === 'uploading'  && <div className="spinner" style={{ borderColor: 'rgba(99,102,241,0.2)', borderTopColor: 'var(--primary)' }} />}
                            {f.status === 'processing' && <div className="spinner" style={{ borderColor: 'rgba(168,85,247,0.2)', borderTopColor: 'var(--secondary)' }} />}
                            {f.status === 'completed'  && <Zap size={12} aria-hidden />}
                            {f.status === 'failed'     && <X size={12} aria-hidden />}
                            <span>{f.status.toUpperCase()}</span>
                          </div>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                          <button onClick={e => { e.stopPropagation(); removeFile(f.id); }} disabled={isUploading} className="toggle-btn" aria-label={`Remove ${f.name}`} style={{ padding: '4px 8px', color: 'var(--danger)' }}><Trash2 size={14} aria-hidden /></button>
                          {f.status === 'pending' && (
                            <button onClick={e => { e.stopPropagation(); handleBenchmarkFile(f.id); }} disabled={isUploading} className="toggle-btn" title="Benchmark Seq vs Par" aria-label={`Benchmark ${f.name}`} style={{ padding: '4px 8px', color: 'var(--accent)' }}><Gauge size={14} aria-hidden /></button>
                          )}
                        </div>
                      </div>
                      <div className="progress-bar-container"><div className="progress-bar" style={{ width: `${f.progress}%` }} /></div>
                      {f.status === 'completed' && (
                        <div className="file-metrics" onClick={() => setActiveCompareId(f.id)} style={{ cursor: 'pointer' }} title="Click to compare">
                          <span>Proc: <span className="file-metrics-val">{f.processingTimeMs}ms</span></span>
                          <span>Net: <span className="file-metrics-val">{f.uploadTimeMs}ms</span></span>
                          <span>Size: <span className="file-metrics-val">{formatSize(f.processedSize)}</span></span>
                        </div>
                      )}
                      {f.error && <div className="file-metrics" style={{ color: 'var(--danger)', fontSize: '11px' }}>✕ {f.error}</div>}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Compare Slider */}
            {activeImage && (
              <section className="compare-container glass-card">
                <h2 className="glass-card-title"><Layers size={18} aria-hidden /> Visual Comparison — {pipelineLabel}</h2>
                <div ref={compareContainerRef} className="compare-viewer"
                  onMouseMove={e => isDraggingSlider.current && handleSliderMove(e.clientX)}
                  onTouchMove={e => isDraggingSlider.current && e.touches.length > 0 && handleSliderMove(e.touches[0].clientX)}>
                  <img src={activeImage.thumbnail} alt="Original" className="compare-image compare-original" />
                  <div className="compare-image compare-processed" style={{ clipPath: `polygon(0 0, ${sliderPosition}% 0, ${sliderPosition}% 100%, 0 100%)` }}>
                    <img src={activeImage.processedUrl} alt="Processed" />
                  </div>
                  <div className="compare-badge compare-badge-original">Original</div>
                  <div className="compare-badge compare-badge-processed">{pipelineLabel} · {activeImage.processingTimeMs}ms</div>
                  <div className="compare-slider-handle" style={{ left: `${sliderPosition}%` }} onMouseDown={handleMouseDown} onTouchStart={handleMouseDown} role="slider" aria-valuenow={Math.round(sliderPosition)} aria-valuemin={0} aria-valuemax={100}>
                    <div className="compare-slider-button"><Sliders size={16} aria-hidden /></div>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.5rem', marginTop: '0.5rem' }}>
                  <div className="stat-box" style={{ background: 'rgba(15,23,42,0.4)' }}>
                    <span className="stat-label">Resolution</span>
                    <span className="stat-value" style={{ fontSize: '1.25rem' }}>{activeImage.width || '?'} × {activeImage.height || '?'}</span>
                    <p className="form-hint">{activeImage.width && activeImage.height ? `${((activeImage.width * activeImage.height) / 1e6).toFixed(1)} MP` : ''}</p>
                  </div>
                  <div className="stat-box" style={{ background: 'rgba(15,23,42,0.4)' }}>
                    <span className="stat-label">Speedup Factor</span>
                    <span className="stat-value highlight" style={{ fontSize: '1.25rem' }}>
                      {activeImage.sequentialTimeMs && activeImage.parallelTimeMs
                        ? `${benchmarkSpeedup}× Faster`
                        : <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>Click <Gauge size={12} style={{ display: 'inline', margin: '0 2px' }} /> to benchmark</span>}
                    </span>
                    <p className="form-hint">{activeImage.sequentialTimeMs ? `Seq: ${activeImage.sequentialTimeMs}ms · Par: ${activeImage.parallelTimeMs}ms` : 'Run benchmark to compare thread performance.'}</p>
                  </div>
                </div>

                {activeImage.sequentialTimeMs && activeImage.parallelTimeMs && (
                  <div className="chart-container" style={{ margin: 0 }}>
                    <div className="chart-header">
                      <span className="chart-title">CPU Processing Latency (Lower is Better)</span>
                      <span className="form-hint">{threads} Threads · {pipeline.length} filter{pipeline.length > 1 ? 's' : ''}</span>
                    </div>
                    <div className="chart-bars">
                      <div className="chart-row"><div className="chart-row-label">Sequential (1 Core)</div><div className="chart-row-bar-wrapper"><div className="chart-row-bar" style={{ width: '100%' }} /><span className="chart-row-value">{activeImage.sequentialTimeMs} ms</span></div></div>
                      <div className="chart-row"><div className="chart-row-label">Parallel ({threads} Cores)</div><div className="chart-row-bar-wrapper"><div className="chart-row-bar comparison-bar" style={{ width: `${(activeImage.parallelTimeMs / activeImage.sequentialTimeMs) * 100}%` }} /><span className="chart-row-value">{activeImage.parallelTimeMs} ms</span></div></div>
                    </div>
                  </div>
                )}
              </section>
            )}

            <HistorySection history={history} loading={historyLoading} />
          </main>
        </div>
      )}

      {/* ══════════════════ TRADITIONAL SEQUENTIAL TAB ════════════════════════ */}
      {activeTab === 'compare' && (
        <div className="dashboard-grid tab-content">
          <aside className="glass-card">
            <h2 className="glass-card-title"><Settings size={18} aria-hidden /> Traditional Config</h2>

            <div className="form-group">
              <label className="form-label">Filter Pipeline</label>
              <FilterPipelinePicker
                pipeline={traditionalPipeline}
                onToggle={toggleTraditionalFilter}
                onRemove={removeTraditionalFilter}
                disabled={isTraditionalRunning}
              />
            </div>

            <div className="form-group">
              <label className="form-label">Execution Architecture</label>
              <div className="stat-box" style={{ padding: '0.75rem', textAlign: 'left', background: 'rgba(15,23,42,0.6)' }}>
                <span className="stat-label">Execution Mode</span>
                <span className="stat-value" style={{ fontSize: '1rem', color: 'var(--text-secondary)' }}>🐢 Sequential (Single-Thread)</span>
                <p className="form-hint" style={{ marginTop: '0.25rem' }}>Runs pixel-by-pixel loops sequentially on exactly 1 CPU core.</p>
              </div>
            </div>

            <button onClick={runTraditionalProcessing} disabled={isTraditionalRunning || !traditionalFiles.length || traditionalFiles.every(f => f.status === 'completed') || traditionalPipeline.length === 0} className="btn" style={{ marginTop: '1rem' }}>
              {isTraditionalRunning
                ? <><div className="spinner" /><span>Processing (1 Core)...</span></>
                : <><Play size={16} aria-hidden /><span>Process Traditional ({traditionalFiles.filter(f => f.status === 'pending' || f.status === 'failed').length})</span></>}
            </button>

            {traditionalPipeline.length === 0 && (
              <p className="form-hint" style={{ marginTop: '0.5rem', color: 'var(--warning)', textAlign: 'center' }}>⚠ Select at least one filter</p>
            )}

            {traditionalFiles.length > 0 && (
              <button onClick={clearTraditionalFiles} disabled={isTraditionalRunning} className="btn btn-secondary" style={{ marginTop: '0.75rem' }}>
                <Trash2 size={16} aria-hidden /> Reset Workspace
              </button>
            )}
          </aside>

          <main style={{ display: 'flex', flexDirection: 'column', gap: '2rem' }}>
            {/* Live Traditional Stopwatch Timer Banner */}
            {(isTraditionalRunning || traditionalElapsedMs > 0) && (
              <div className={`live-timer-banner ${isTraditionalRunning ? 'active' : 'completed'}`}>
                <div className="live-timer-header">
                  <div className={`live-timer-dot ${isTraditionalRunning ? 'pulsing' : 'done'}`} />
                  <div>
                    <div className="live-timer-title">
                      {isTraditionalRunning
                        ? '🐢 Traditional (Sequential 1-Core) Execution in Progress'
                        : '✅ Traditional (Sequential 1-Core) Execution Complete'}
                    </div>
                    <div className="live-timer-subtitle">
                      {isTraditionalRunning
                        ? 'Live stopwatch measuring traditional single-core execution time'
                        : 'Total traditional single-core wall-clock time elapsed'}
                    </div>
                  </div>
                </div>
                <div className="live-timer-display">
                  <span className="live-timer-digits">{formatTimeWithMs(traditionalElapsedMs).formatted}</span>
                  <span className="live-timer-ms">({formatTimeWithMs(traditionalElapsedMs).rawMs})</span>
                </div>
              </div>
            )}

            {traditionalStats && (
              <section className="stats-container">
                <div className="stat-box"><span className="stat-label">Processed</span><span className="stat-value">{traditionalStats.count} / {traditionalStats.total}</span></div>
                <div className="stat-box"><span className="stat-label">Data Size</span><span className="stat-value">{formatSize(traditionalStats.totalSize)}</span></div>
                <div className="stat-box"><span className="stat-label">Traditional Latency</span><span className="stat-value highlight" style={{ color: 'var(--text-secondary)' }}>{traditionalStats.avgTime} ms</span></div>
                <div className="stat-box"><span className="stat-label">Architecture</span><span className="stat-value" style={{ fontSize: '1.1rem' }}>1 Core (No Concurrency)</span></div>
              </section>
            )}

            <div className="glass-card" style={{ padding: '1rem' }}>
              <div className={`upload-zone ${traditionalDragActive ? 'dragging' : ''}`}
                onDragEnter={handleTraditionalDrag} onDragOver={handleTraditionalDrag} onDragLeave={handleTraditionalDrag} onDrop={handleTraditionalDrop}
                onClick={() => document.getElementById('traditional-file-upload-input')?.click()}
                role="button" tabIndex={0} aria-label="Upload images for traditional processing"
                onKeyDown={e => e.key === 'Enter' && document.getElementById('traditional-file-upload-input')?.click()}>
                <input id="traditional-file-upload-input" type="file" multiple accept="image/*" onChange={handleTraditionalFileChange} style={{ display: 'none' }} />
                <Upload className="upload-icon" aria-hidden />
                <div className="upload-text">
                  <h3>Drag & Drop images or click to select</h3>
                  <p>Process images using standard single-threaded sequential algorithm</p>
                </div>
              </div>

              {traditionalFiles.length > 0 && (
                <div className="file-list">
                  {traditionalFiles.map(f => (
                    <div key={f.id} className={`file-item ${activeTraditionalId === f.id ? 'active' : ''}`} onClick={() => f.status === 'completed' && setActiveTraditionalId(f.id)} style={{ cursor: f.status === 'completed' ? 'pointer' : 'default' }}>
                      <div className="file-item-header">
                        <img src={f.thumbnail} alt={f.name} className="file-thumbnail" loading="lazy" />
                        <div className="file-info">
                          <div className="file-name" title={f.name}>{f.name}</div>
                          <div className="file-size">{formatSize(f.originalSize)}</div>
                          <div className={`file-status status-${f.status}`}>
                            {f.status === 'pending'    && <Clock size={12} aria-hidden />}
                            {f.status === 'uploading'  && <div className="spinner" style={{ borderColor: 'rgba(99,102,241,0.2)', borderTopColor: 'var(--primary)' }} />}
                            {f.status === 'processing' && <div className="spinner" style={{ borderColor: 'rgba(168,85,247,0.2)', borderTopColor: 'var(--secondary)' }} />}
                            {f.status === 'completed'  && <Zap size={12} aria-hidden />}
                            {f.status === 'failed'     && <X size={12} aria-hidden />}
                            <span>{f.status.toUpperCase()}</span>
                          </div>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                          <button onClick={e => { e.stopPropagation(); removeTraditionalFile(f.id); }} disabled={isTraditionalRunning} className="toggle-btn" aria-label={`Remove ${f.name}`} style={{ padding: '4px 8px', color: 'var(--danger)' }}><Trash2 size={14} aria-hidden /></button>
                        </div>
                      </div>
                      <div className="progress-bar-container"><div className="progress-bar" style={{ width: `${f.progress}%` }} /></div>
                      {f.status === 'completed' && (
                        <div className="file-metrics">
                          <span>Traditional Time: <span className="file-metrics-val">{f.processingTimeMs}ms</span></span>
                          <span>Output: <span className="file-metrics-val">{formatSize(f.processedSize)}</span></span>
                          <span>Res: <span className="file-metrics-val">{f.width}×{f.height}</span></span>
                        </div>
                      )}
                      {f.error && <div className="file-metrics" style={{ color: 'var(--danger)', fontSize: '11px' }}>✕ {f.error}</div>}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Split Slider for Traditional Processed Output */}
            {activeTraditionalImage && (
              <section className="compare-container glass-card">
                <h2 className="glass-card-title"><Layers size={18} aria-hidden /> Visual Output — Traditional (1 Core)</h2>
                <div ref={compareContainerRef} className="compare-viewer"
                  onMouseMove={e => isDraggingSlider.current && handleSliderMove(e.clientX)}
                  onTouchMove={e => isDraggingSlider.current && e.touches.length > 0 && handleSliderMove(e.touches[0].clientX)}>
                  <img src={activeTraditionalImage.thumbnail} alt="Original" className="compare-image compare-original" />
                  <div className="compare-image compare-processed" style={{ clipPath: `polygon(0 0, ${sliderPosition}% 0, ${sliderPosition}% 100%, 0 100%)` }}>
                    <img src={activeTraditionalImage.processedUrl} alt="Processed" />
                  </div>
                  <div className="compare-badge compare-badge-original">Original</div>
                  <div className="compare-badge compare-badge-processed">Traditional (1 Core) · {activeTraditionalImage.processingTimeMs}ms</div>
                  <div className="compare-slider-handle" style={{ left: `${sliderPosition}%` }} onMouseDown={handleMouseDown} onTouchStart={handleMouseDown} role="slider" aria-valuenow={Math.round(sliderPosition)} aria-valuemin={0} aria-valuemax={100}>
                    <div className="compare-slider-button"><Sliders size={16} aria-hidden /></div>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.5rem', marginTop: '0.5rem' }}>
                  <div className="stat-box" style={{ background: 'rgba(15,23,42,0.4)' }}>
                    <span className="stat-label">Resolution</span>
                    <span className="stat-value" style={{ fontSize: '1.25rem' }}>{activeTraditionalImage.width || '?'} × {activeTraditionalImage.height || '?'}</span>
                  </div>
                  <div className="stat-box" style={{ background: 'rgba(15,23,42,0.4)' }}>
                    <span className="stat-label">Traditional Single-Core Latency</span>
                    <span className="stat-value highlight" style={{ fontSize: '1.25rem', color: 'var(--text-secondary)' }}>
                      {activeTraditionalImage.processingTimeMs} ms
                    </span>
                  </div>
                </div>
              </section>
            )}

            <HistorySection history={history} loading={historyLoading} />
          </main>
        </div>
      )}
    </div>
  );
}

// ─── History Section ────────────────────────────────────────────────────────────

const HistorySection = React.memo(function HistorySection({ history, loading }: { history: HistoryItem[]; loading: boolean }) {
  return (
    <section className="history-section glass-card">
      <h2 className="glass-card-title">
        <History size={18} aria-hidden />
        Processing History
        {history.length > 0 && <span style={{ marginLeft: 'auto', fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 400 }}>Last {history.length} records</span>}
      </h2>
      {loading ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
          {[0,1,2,3].map(i => <div key={i} className="skeleton skeleton-row" />)}
        </div>
      ) : history.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-icon"><BarChart3 size={40} /></div>
          <h4>No processing history yet</h4>
          <p>Process images with a database connection to see history here.</p>
        </div>
      ) : (
        <div className="history-table-container">
          <table className="history-table">
            <thead><tr><th>Filename</th><th>Pipeline</th><th>Mode</th><th>Cores</th><th>Latency</th><th>Size</th><th>Timestamp</th></tr></thead>
            <tbody>
              {history.map(item => (
                <tr key={item.id}>
                  <td style={{ fontWeight: 600, maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.name}</td>
                  <td style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: '0.8rem' }}>{item.filterApplied}</td>
                  <td style={{ color: item.concurrencyMode === 'PARALLEL' ? 'var(--accent)' : 'var(--text-muted)' }}>{item.concurrencyMode}</td>
                  <td>{item.threadCount}</td>
                  <td style={{ fontWeight: 700 }}>{item.processingTimeMs} ms</td>
                  <td>{formatSize(item.size)}</td>
                  <td style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{new Date(item.createdAt).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
});
