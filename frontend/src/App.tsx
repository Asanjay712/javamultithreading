import React, { useState, useEffect, useRef } from 'react';
import { 
  Upload, 
  Settings, 
  Play, 
  History, 
  Trash2, 
  Sliders, 
  Gauge, 
  Clock, 
  Zap, 
  Layers, 
  Database
} from 'lucide-react';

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
  // Benchmark details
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

export default function App() {
  // Input Settings
  const [filter, setFilter] = useState<string>('blur');
  const [mode, setMode] = useState<'SEQUENTIAL' | 'PARALLEL'>('PARALLEL');
  const [threads, setThreads] = useState<number>(4);
  const [concurrency, setConcurrency] = useState<number>(4);
  const [uploadMethod, setUploadMethod] = useState<'concurrent' | 'batch'>('concurrent');
  
  // Files State
  const [files, setFiles] = useState<FileRecord[]>([]);
  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [dragActive, setDragActive] = useState<boolean>(false);
  
  // Selected Image for Comparison
  const [activeCompareId, setActiveCompareId] = useState<string | null>(null);
  const [sliderPosition, setSliderPosition] = useState<number>(50);
  const compareContainerRef = useRef<HTMLDivElement>(null);
  const isDraggingSlider = useRef<boolean>(false);
  
  // History State
  const [history, setHistory] = useState<HistoryItem[]>([]);
  
  // Fetch History on Mount
  useEffect(() => {
    fetchHistory();
  }, []);
  
  const fetchHistory = async () => {
    try {
      const response = await fetch('http://localhost:8080/api/images/history');
      if (response.ok) {
        const data = await response.json();
        setHistory(data);
      }
    } catch (e) {
      console.warn("Failed to fetch history (backend might be offline or Postgres is not ready):", e);
    }
  };

  // Drag and drop handlers
  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "dragenter" || e.type === "dragover") {
      setDragActive(true);
    } else if (e.type === "dragleave") {
      setDragActive(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      addFiles(e.dataTransfer.files);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      addFiles(e.target.files);
    }
  };

  const addFiles = (fileList: FileList) => {
    const newFiles: FileRecord[] = [];
    for (let i = 0; i < fileList.length; i++) {
      const f = fileList[i];
      if (!f.type.startsWith('image/')) continue;
      
      newFiles.push({
        id: Math.random().toString(36).substring(2, 9),
        file: f,
        name: f.name,
        thumbnail: URL.createObjectURL(f),
        status: 'pending',
        progress: 0,
        uploadTimeMs: 0,
        processingTimeMs: 0,
        originalSize: f.size,
        processedSize: 0,
        processedUrl: ''
      });
    }
    setFiles(prev => [...prev, ...newFiles]);
  };

  const removeFile = (id: string) => {
    setFiles(prev => {
      const fileToRemove = prev.find(f => f.id === id);
      if (fileToRemove) {
        URL.revokeObjectURL(fileToRemove.thumbnail);
      }
      return prev.filter(f => f.id !== id);
    });
    if (activeCompareId === id) {
      setActiveCompareId(null);
    }
  };

  const clearFiles = () => {
    files.forEach(f => URL.revokeObjectURL(f.thumbnail));
    setFiles([]);
    setActiveCompareId(null);
  };

  // Helper to update a file's state
  const updateFile = (id: string, updates: Partial<FileRecord>) => {
    setFiles(prev => prev.map(f => f.id === id ? { ...f, ...updates } : f));
  };

  // 1. Process Single File (Sequential or Parallel)
  const processSingleFile = (fileRecord: FileRecord, overrideMode?: 'SEQUENTIAL' | 'PARALLEL'): Promise<void> => {
    return new Promise((resolve) => {
      const selectedMode = overrideMode || mode;
      
      updateFile(fileRecord.id, { 
        status: 'uploading', 
        progress: 0, 
        error: undefined 
      });
      
      const xhr = new XMLHttpRequest();
      const formData = new FormData();
      formData.append('file', fileRecord.file);
      formData.append('filter', filter);
      formData.append('mode', selectedMode);
      formData.append('threads', threads.toString());
      
      const uploadStartTime = performance.now();
      
      // Track upload progress
      xhr.upload.addEventListener('progress', (e) => {
        if (e.lengthComputable) {
          const percent = Math.round((e.loaded / e.total) * 100);
          // Limit upload stage to 90%, reserve last 10% for backend processing
          const scaledProgress = Math.round(percent * 0.9);
          updateFile(fileRecord.id, { progress: scaledProgress });
        }
      });
      
      // When upload completes, set to processing state
      xhr.upload.addEventListener('load', () => {
        updateFile(fileRecord.id, { status: 'processing', progress: 90 });
      });
      
      xhr.addEventListener('load', () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            const response = JSON.parse(xhr.responseText);
            const uploadEndTime = performance.now();
            const totalDuration = Math.round(uploadEndTime - uploadStartTime);
            const networkTime = Math.max(0, totalDuration - response.processingTimeMs);
            
            updateFile(fileRecord.id, {
              status: 'completed',
              progress: 100,
              uploadTimeMs: networkTime,
              processingTimeMs: response.processingTimeMs,
              originalSize: response.originalSize,
              processedSize: response.processedSize,
              processedUrl: response.processedImage,
              width: response.width,
              height: response.height
            });
            
            // Set as active compared image if none is set
            setActiveCompareId(curr => curr === null ? fileRecord.id : curr);
            
          } catch (err) {
            updateFile(fileRecord.id, { status: 'failed', error: 'Failed to parse server response.' });
          }
        } else {
          updateFile(fileRecord.id, { status: 'failed', error: `Server error: ${xhr.status} ${xhr.statusText}` });
        }
        resolve();
      });
      
      xhr.addEventListener('error', () => {
        updateFile(fileRecord.id, { status: 'failed', error: 'Network error occurred.' });
        resolve();
      });
      
      xhr.open('POST', 'http://localhost:8080/api/images/process');
      xhr.send(formData);
    });
  };

  // 2. Concurrent Upload Manager (Handles Front-end Concurrency)
  const runConcurrentUploads = async (pendingFiles: FileRecord[]) => {
    setIsUploading(true);
    const queue = [...pendingFiles];
    const activeWorkers: Promise<void>[] = [];
    
    // Worker loop
    const worker = async () => {
      while (queue.length > 0) {
        const nextFile = queue.shift();
        if (!nextFile) continue;
        await processSingleFile(nextFile);
      }
    };
    
    // Spawn workers matching the frontend concurrency level
    const workerCount = Math.min(concurrency, queue.length);
    for (let i = 0; i < workerCount; i++) {
      activeWorkers.push(worker());
    }
    
    await Promise.all(activeWorkers);
    setIsUploading(false);
    fetchHistory();
  };

  // 3. Batch Server Processing (Single HTTP Request)
  const runServerBatchUpload = async (pendingFiles: FileRecord[]) => {
    setIsUploading(true);
    
    // Set all pending files to uploading
    pendingFiles.forEach(f => {
      updateFile(f.id, { status: 'uploading', progress: 10 });
    });
    
    const xhr = new XMLHttpRequest();
    const formData = new FormData();
    pendingFiles.forEach(f => {
      formData.append('files', f.file);
    });
    formData.append('filter', filter);
    formData.append('mode', mode);
    formData.append('threads', threads.toString());
    
    xhr.upload.addEventListener('progress', (e) => {
      if (e.lengthComputable) {
        const percent = Math.round((e.loaded / e.total) * 90);
        pendingFiles.forEach(f => {
          updateFile(f.id, { progress: Math.max(10, percent) });
        });
      }
    });
    
    xhr.upload.addEventListener('load', () => {
      pendingFiles.forEach(f => {
        updateFile(f.id, { status: 'processing', progress: 90 });
      });
    });
    
    xhr.addEventListener('load', () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const response = JSON.parse(xhr.responseText);
          const resultsMap = new Map<string, any>();
          
          response.results.forEach((item: any) => {
            resultsMap.set(item.name, item);
          });
          
          pendingFiles.forEach(f => {
            const res = resultsMap.get(f.name);
            if (res) {
              updateFile(f.id, {
                status: 'completed',
                progress: 100,
                processingTimeMs: res.processingTimeMs,
                originalSize: res.originalSize,
                processedSize: res.processedSize,
                processedUrl: res.processedImage,
                width: res.width,
                height: res.height
              });
            } else {
              updateFile(f.id, { status: 'failed', error: 'Missing batch result' });
            }
          });
          
          // Auto select first file for comparison
          if (pendingFiles.length > 0) {
            setActiveCompareId(pendingFiles[0].id);
          }
          
        } catch (e) {
          pendingFiles.forEach(f => updateFile(f.id, { status: 'failed', error: 'Parsing batch error' }));
        }
      } else {
        pendingFiles.forEach(f => updateFile(f.id, { status: 'failed', error: `Batch failed: ${xhr.status}` }));
      }
      setIsUploading(false);
      fetchHistory();
    });
    
    xhr.addEventListener('error', () => {
      pendingFiles.forEach(f => updateFile(f.id, { status: 'failed', error: 'Network error.' }));
      setIsUploading(false);
    });
    
    xhr.open('POST', 'http://localhost:8080/api/images/process-batch');
    xhr.send(formData);
  };

  // Run the full pipeline
  const handleStartProcessing = () => {
    const pending = files.filter(f => f.status === 'pending' || f.status === 'failed');
    if (pending.length === 0) return;
    
    if (uploadMethod === 'concurrent') {
      runConcurrentUploads(pending);
    } else {
      runServerBatchUpload(pending);
    }
  };

  // Benchmark function: Runs SEQUENTIAL and PARALLEL side-by-side to gather benchmark data
  const handleBenchmarkFile = async (id: string) => {
    const target = files.find(f => f.id === id);
    if (!target || isUploading) return;
    
    setIsUploading(true);
    
    // Reset status for benchmarking
    updateFile(id, { 
      status: 'uploading', 
      progress: 0,
      sequentialTimeMs: undefined,
      parallelTimeMs: undefined 
    });
    
    // Helper to send benchmark API call
    const runBenchmarkRequest = (modeType: 'SEQUENTIAL' | 'PARALLEL'): Promise<number> => {
      return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        const formData = new FormData();
        formData.append('file', target.file);
        formData.append('filter', filter);
        formData.append('mode', modeType);
        formData.append('threads', threads.toString());
        
        xhr.addEventListener('load', () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            const data = JSON.parse(xhr.responseText);
            resolve(data.processingTimeMs);
          } else {
            reject(new Error(`Benchmark failed: ${xhr.statusText}`));
          }
        });
        xhr.addEventListener('error', () => reject(new Error('Network error')));
        xhr.open('POST', 'http://localhost:8080/api/images/process');
        xhr.send(formData);
      });
    };

    try {
      updateFile(id, { status: 'processing', progress: 20 });
      // 1. Run Sequential Benchmark
      const seqTime = await runBenchmarkRequest('SEQUENTIAL');
      updateFile(id, { progress: 60, sequentialTimeMs: seqTime });
      
      // 2. Run Parallel Benchmark
      const parTime = await runBenchmarkRequest('PARALLEL');
      
      // 3. Complete and get processed image from parallel run (to show result)
      const xhr = new XMLHttpRequest();
      const formData = new FormData();
      formData.append('file', target.file);
      formData.append('filter', filter);
      formData.append('mode', 'PARALLEL');
      formData.append('threads', threads.toString());
      
      xhr.addEventListener('load', () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          const data = JSON.parse(xhr.responseText);
          updateFile(id, {
            status: 'completed',
            progress: 100,
            sequentialTimeMs: seqTime,
            parallelTimeMs: parTime,
            processingTimeMs: parTime, // default to parallel for stats
            originalSize: data.originalSize,
            processedSize: data.processedSize,
            processedUrl: data.processedImage,
            width: data.width,
            height: data.height
          });
          setActiveCompareId(id);
        }
        setIsUploading(false);
        fetchHistory();
      });
      xhr.open('POST', 'http://localhost:8080/api/images/process');
      xhr.send(formData);
      
    } catch (e: any) {
      updateFile(id, { status: 'failed', error: e.message || 'Benchmark error' });
      setIsUploading(false);
    }
  };

  // Image Comparison Slider logic
  const handleSliderMove = (clientX: number) => {
    if (!compareContainerRef.current) return;
    const rect = compareContainerRef.current.getBoundingClientRect();
    const x = clientX - rect.left;
    const percentage = Math.max(0, Math.min(100, (x / rect.width) * 100));
    setSliderPosition(percentage);
  };

  const handleMouseDown = () => {
    isDraggingSlider.current = true;
  };

  useEffect(() => {
    const handleMouseUp = () => {
      isDraggingSlider.current = false;
    };
    
    const handleMouseMove = (e: MouseEvent) => {
      if (!isDraggingSlider.current) return;
      handleSliderMove(e.clientX);
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (!isDraggingSlider.current || e.touches.length === 0) return;
      handleSliderMove(e.touches[0].clientX);
    };

    window.addEventListener('mouseup', handleMouseUp);
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('touchmove', handleTouchMove);

    return () => {
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('touchmove', handleTouchMove);
    };
  }, []);

  // Performance calculations
  const activeImage = files.find(f => f.id === activeCompareId && f.status === 'completed');
  
  const completedFiles = files.filter(f => f.status === 'completed');
  const totalOriginalSize = completedFiles.reduce((acc, f) => acc + f.originalSize, 0);
  const totalProcessedTime = completedFiles.reduce((acc, f) => acc + f.processingTimeMs, 0);
  const averageTime = completedFiles.length > 0 ? Math.round(totalProcessedTime / completedFiles.length) : 0;
  
  // Calculate speedup factor if benchmark exists
  const benchmarkSpeedup = activeImage && activeImage.sequentialTimeMs && activeImage.parallelTimeMs
    ? (activeImage.sequentialTimeMs / activeImage.parallelTimeMs).toFixed(2)
    : null;

  return (
    <div className="app-container">
      {/* Header */}
      <header className="app-header">
        <div className="brand">
          <div className="brand-icon">AG</div>
          <div>
            <h1 className="brand-title">Antigravity Image Processor</h1>
            <p className="brand-subtitle">High-Performance Multithreaded Image Filtering</p>
          </div>
        </div>
        
        <div className="info-banner" style={{ margin: 0 }}>
          <Database size={16} />
          <span>PostgreSQL Active Profile Ready</span>
        </div>
      </header>

      {/* Main Dashboard Layout */}
      <div className="dashboard-grid">
        
        {/* Sidebar Controls */}
        <aside className="glass-card">
          <h2 className="glass-card-title">
            <Settings size={18} className="bounce-arrow" />
            Configuration
          </h2>

          {/* Filter Selection */}
          <div className="form-group">
            <label className="form-label">Select Image Filter</label>
            <select 
              value={filter} 
              onChange={(e) => setFilter(e.target.value)} 
              className="form-select"
              disabled={isUploading}
            >
              <option value="blur">Gaussian Blur (5x5 CPU Convolution)</option>
              <option value="sepia">Sepia Matrix Shift</option>
              <option value="grayscale">Luminance Grayscale</option>
              <option value="vignette">Radial Shaded Vignette</option>
              <option value="invert">RGB Color Inversion</option>
            </select>
            <p className="form-hint">
              {filter === 'blur' && 'Gaussian Blur is highly CPU-bound, making it perfect for demonstrating thread scaling.'}
              {filter === 'sepia' && 'Applies warm tone transformations on RGB components.'}
              {filter === 'grayscale' && 'Converts image into luminance-weighted grayscale.'}
              {filter === 'vignette' && 'Fades edges radial distance outer radius towards center.'}
              {filter === 'invert' && 'Negates all color channels (255 - pixel).'}
            </p>
          </div>

          {/* Concurrency Mode */}
          <div className="form-group">
            <label className="form-label">Backend Processing Mode</label>
            <div className="toggle-group">
              <button 
                type="button"
                className={`toggle-btn ${mode === 'SEQUENTIAL' ? 'active' : ''}`}
                onClick={() => setMode('SEQUENTIAL')}
                disabled={isUploading}
              >
                Sequential (1 Core)
              </button>
              <button 
                type="button"
                className={`toggle-btn ${mode === 'PARALLEL' ? 'active' : ''}`}
                onClick={() => setMode('PARALLEL')}
                disabled={isUploading}
              >
                Parallel (Multi-Thread)
              </button>
            </div>
          </div>

          {/* Thread Count (Backend) */}
          {mode === 'PARALLEL' && (
            <div className="form-group">
              <label className="form-label">Backend JVM Thread Pool Size</label>
              <div className="range-slider-container">
                <input 
                  type="range" 
                  min="2" 
                  max="16" 
                  value={threads} 
                  onChange={(e) => setThreads(parseInt(e.target.value))}
                  className="range-slider"
                  disabled={isUploading}
                />
                <span className="range-value">{threads}</span>
              </div>
              <p className="form-hint">Slices the image and processes segments concurrently in JVM threads.</p>
            </div>
          )}

          {/* Upload Strategy */}
          <div className="form-group">
            <label className="form-label">Batch Upload Strategy</label>
            <div className="toggle-group">
              <button 
                type="button"
                className={`toggle-btn ${uploadMethod === 'concurrent' ? 'active' : ''}`}
                onClick={() => setUploadMethod('concurrent')}
                disabled={isUploading}
              >
                Frontend Queue
              </button>
              <button 
                type="button"
                className={`toggle-btn ${uploadMethod === 'batch' ? 'active' : ''}`}
                onClick={() => setUploadMethod('batch')}
                disabled={isUploading}
              >
                Server-side Batch
              </button>
            </div>
            <p className="form-hint">
              {uploadMethod === 'concurrent' 
                ? 'Concurrently fires multiple network requests to simulate queue processing.'
                : 'Uploads all photos in a single request; backend handles batch thread spawning.'}
            </p>
          </div>

          {/* Frontend Queue Concurrency */}
          {uploadMethod === 'concurrent' && (
            <div className="form-group">
              <label className="form-label">Frontend Concurrent Requests</label>
              <div className="range-slider-container">
                <input 
                  type="range" 
                  min="1" 
                  max="8" 
                  value={concurrency} 
                  onChange={(e) => setConcurrency(parseInt(e.target.value))}
                  className="range-slider"
                  disabled={isUploading}
                />
                <span className="range-value">{concurrency}</span>
              </div>
              <p className="form-hint">Specifies how many uploads to process concurrently in the browser.</p>
            </div>
          )}

          {/* Run Control Button */}
          <button 
            onClick={handleStartProcessing} 
            disabled={isUploading || files.length === 0 || files.every(f => f.status === 'completed')}
            className="btn"
            style={{ marginTop: '1rem' }}
          >
            {isUploading ? (
              <>
                <div className="spinner" />
                Processing Batch...
              </>
            ) : (
              <>
                <Play size={16} />
                Process Upload Queue ({files.filter(f => f.status === 'pending' || f.status === 'failed').length})
              </>
            )}
          </button>

          {files.length > 0 && (
            <button 
              onClick={clearFiles} 
              disabled={isUploading}
              className="btn btn-secondary"
              style={{ marginTop: '0.75rem' }}
            >
              <Trash2 size={16} />
              Reset Workspace
            </button>
          )}
        </aside>

        {/* Main Content Area */}
        <main style={{ display: 'flex', flexDirection: 'column', gap: '2rem' }}>
          
          {/* Top Info Stat Boxes (Only displays if files are processed) */}
          {completedFiles.length > 0 && (
            <section className="stats-container">
              <div className="stat-box">
                <span className="stat-label">Processed Files</span>
                <span className="stat-value">{completedFiles.length} / {files.length}</span>
              </div>
              <div className="stat-box">
                <span className="stat-label">Total Data Size</span>
                <span className="stat-value">{(totalOriginalSize / (1024 * 1024)).toFixed(2)} MB</span>
              </div>
              <div className="stat-box">
                <span className="stat-label">Avg. Process Latency</span>
                <span className="stat-value highlight">{averageTime} ms</span>
              </div>
              <div className="stat-box">
                <span className="stat-label">Backend Threads</span>
                <span className="stat-value">{mode === 'PARALLEL' ? threads : 1} Cores</span>
              </div>
            </section>
          )}

          {/* Upload Drop Zone */}
          <div className="glass-card" style={{ padding: '1rem' }}>
            <div 
              className={`upload-zone ${dragActive ? 'dragging' : ''}`}
              onDragEnter={handleDrag}
              onDragOver={handleDrag}
              onDragLeave={handleDrag}
              onDrop={handleDrop}
              onClick={() => document.getElementById('file-upload-input')?.click()}
            >
              <input 
                id="file-upload-input"
                type="file" 
                multiple 
                accept="image/*"
                onChange={handleFileChange}
                style={{ display: 'none' }}
              />
              <Upload className="upload-icon" />
              <div className="upload-text">
                <h3>Drag & Drop images or click to select</h3>
                <p>Supports PNG, JPG, JPEG, and WebP (up to 50MB per file)</p>
              </div>
            </div>

            {/* List of files selected */}
            {files.length > 0 && (
              <div className="file-list">
                {files.map(f => (
                  <div key={f.id} className={`file-item ${activeCompareId === f.id ? 'active' : ''}`}>
                    <div className="file-item-header">
                      <img src={f.thumbnail} alt={f.name} className="file-thumbnail" />
                      <div className="file-info">
                        <div className="file-name" title={f.name}>{f.name}</div>
                        <div className="file-size">{(f.originalSize / 1024).toFixed(1)} KB</div>
                        <div className={`file-status status-${f.status}`}>
                          {f.status === 'pending' && <Clock size={12} />}
                          {f.status === 'uploading' && <div className="spinner" style={{ borderColor: 'rgba(99,102,241,0.2)', borderTopColor: 'var(--primary)' }} />}
                          {f.status === 'processing' && <div className="spinner" style={{ borderColor: 'rgba(168,85,247,0.2)', borderTopColor: 'var(--secondary)' }} />}
                          {f.status === 'completed' && <Zap size={12} />}
                          {f.status === 'failed' && <Trash2 size={12} />}
                          {f.status.toUpperCase()}
                        </div>
                      </div>
                      
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                        <button 
                          onClick={(e) => { e.stopPropagation(); removeFile(f.id); }}
                          disabled={isUploading}
                          className="toggle-btn" 
                          style={{ padding: '4px 6px', color: 'var(--danger)' }}
                        >
                          <Trash2 size={14} />
                        </button>
                        
                        {f.status === 'pending' && (
                          <button 
                            onClick={(e) => { e.stopPropagation(); handleBenchmarkFile(f.id); }}
                            disabled={isUploading}
                            className="toggle-btn"
                            style={{ padding: '4px 6px', color: 'var(--accent)' }}
                            title="Benchmark Sequential vs Parallel execution"
                          >
                            <Gauge size={14} />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="progress-bar-container">
                      <div 
                        className="progress-bar" 
                        style={{ width: `${f.progress}%` }} 
                      />
                    </div>

                    {f.status === 'completed' && (
                      <div className="file-metrics" onClick={() => setActiveCompareId(f.id)} style={{ cursor: 'pointer' }}>
                        <span>Proc: <span className="file-metrics-val">{f.processingTimeMs}ms</span></span>
                        <span>Net: <span className="file-metrics-val">{f.uploadTimeMs}ms</span></span>
                        <span>Size: <span className="file-metrics-val">{(f.processedSize / 1024).toFixed(0)}KB</span></span>
                      </div>
                    )}
                    
                    {f.error && (
                      <div className="file-metrics" style={{ color: 'var(--danger)', fontSize: '11px' }}>
                        Error: {f.error}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Interactive Split-Screen Image Comparison Slider */}
          {activeImage && (
            <section className="compare-container glass-card">
              <h2 className="glass-card-title">
                <Layers size={18} />
                Visual Comparison (Interactive Slider)
              </h2>

              <div 
                ref={compareContainerRef} 
                className="compare-viewer"
                onMouseMove={(e) => isDraggingSlider.current && handleSliderMove(e.clientX)}
                onTouchMove={(e) => isDraggingSlider.current && e.touches.length > 0 && handleSliderMove(e.touches[0].clientX)}
              >
                {/* Original Background Image */}
                <img 
                  src={activeImage.thumbnail} 
                  alt="Original" 
                  className="compare-image compare-original"
                />

                {/* Crop-clipped Processed Overlay Image */}
                <div 
                  className="compare-image compare-processed"
                  style={{ 
                    clipPath: `polygon(0 0, ${sliderPosition}% 0, ${sliderPosition}% 100%, 0 100%)` 
                  }}
                >
                  <img 
                    src={activeImage.processedUrl} 
                    alt="Processed" 
                  />
                </div>

                {/* Badges */}
                <div className="compare-badge compare-badge-original">Original</div>
                <div className="compare-badge compare-badge-processed">{filter} ({activeImage.processingTimeMs}ms)</div>

                {/* Slider Drag Handle */}
                <div 
                  className="compare-slider-handle" 
                  style={{ left: `${sliderPosition}%` }}
                  onMouseDown={handleMouseDown}
                  onTouchStart={handleMouseDown}
                >
                  <div className="compare-slider-button">
                    <Sliders size={16} />
                  </div>
                </div>
              </div>

              {/* Performance Benchmarks panel inside comparison */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.5rem', marginTop: '0.5rem' }}>
                <div className="stat-box" style={{ background: 'rgba(15, 23, 42, 0.4)' }}>
                  <span className="stat-label">Image Resolution</span>
                  <span className="stat-value" style={{ fontSize: '1.25rem' }}>
                    {activeImage.width || '?'} × {activeImage.height || '?'} px
                  </span>
                  <p className="form-hint" style={{ fontSize: '11px' }}>
                    {activeImage.width && activeImage.height ? `${((activeImage.width * activeImage.height) / 1000000).toFixed(1)} Megapixels` : ''}
                  </p>
                </div>
                
                <div className="stat-box" style={{ background: 'rgba(15, 23, 42, 0.4)' }}>
                  <span className="stat-label">Benchmark Speedup</span>
                  <span className="stat-value highlight" style={{ fontSize: '1.25rem' }}>
                    {activeImage.sequentialTimeMs && activeImage.parallelTimeMs ? (
                      <>
                        {benchmarkSpeedup}x Faster
                      </>
                    ) : (
                      <span style={{ fontSize: '0.9rem', color: 'var(--text-muted)' }}>
                        Click <Gauge size={12} style={{ display: 'inline', margin: '0 2px' }} /> in image card to benchmark
                      </span>
                    )}
                  </span>
                  <p className="form-hint" style={{ fontSize: '11px' }}>
                    {activeImage.sequentialTimeMs ? `Seq: ${activeImage.sequentialTimeMs}ms | Par: ${activeImage.parallelTimeMs}ms` : 'Compares 1 core processing vs multi-core threads.'}
                  </p>
                </div>
              </div>

              {/* Dynamic comparison chart for benchmark */}
              {activeImage.sequentialTimeMs && activeImage.parallelTimeMs && (
                <div className="chart-container" style={{ margin: 0 }}>
                  <div className="chart-header">
                    <span className="chart-title">CPU Processing Latency (Lower is Better)</span>
                    <span className="form-hint">{threads} Thread Cores Utilized</span>
                  </div>
                  <div className="chart-bars">
                    <div className="chart-row">
                      <div className="chart-row-label">Sequential (1 Core)</div>
                      <div className="chart-row-bar-wrapper">
                        <div 
                          className="chart-row-bar" 
                          style={{ width: '100%' }}
                        />
                        <span className="chart-row-value">{activeImage.sequentialTimeMs} ms</span>
                      </div>
                    </div>
                    <div className="chart-row">
                      <div className="chart-row-label">Parallel ({threads} Cores)</div>
                      <div className="chart-row-bar-wrapper">
                        <div 
                          className="chart-row-bar comparison-bar" 
                          style={{ 
                            width: `${(activeImage.parallelTimeMs / activeImage.sequentialTimeMs) * 100}%` 
                          }}
                        />
                        <span className="chart-row-value">{activeImage.parallelTimeMs} ms</span>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Database History Section */}
          <section className="history-section glass-card">
            <h2 className="glass-card-title">
              <History size={18} />
              Recent Processed Items (PostgreSQL Sync)
            </h2>
            
            {history.length === 0 ? (
              <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem', textAlign: 'center', padding: '2rem' }}>
                No historical records found. Images processed with DB connections active are displayed here.
              </p>
            ) : (
              <div className="history-table-container">
                <table className="history-table">
                  <thead>
                    <tr>
                      <th>Filename</th>
                      <th>Filter</th>
                      <th>Mode</th>
                      <th>Cores</th>
                      <th>Latency</th>
                      <th>Size</th>
                      <th>Timestamp</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.map(item => (
                      <tr key={item.id}>
                        <td style={{ fontWeight: 600 }}>{item.name}</td>
                        <td>{item.filterApplied}</td>
                        <td style={{ color: item.concurrencyMode === 'PARALLEL' ? 'var(--accent)' : 'var(--text-muted)' }}>
                          {item.concurrencyMode}
                        </td>
                        <td>{item.threadCount}</td>
                        <td style={{ fontWeight: 700 }}>{item.processingTimeMs} ms</td>
                        <td>{(item.size / 1024).toFixed(0)} KB</td>
                        <td style={{ color: 'var(--text-muted)' }}>
                          {new Date(item.createdAt).toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

        </main>
      </div>
    </div>
  );
}
