import React, { useState, useEffect, useCallback } from 'react';
import { 
  HardDrive, 
  Search, 
  Trash2, 
  RefreshCw, 
  Folder, 
  File, 
  ChevronRight, 
  ChevronDown, 
  LayoutGrid, 
  List as ListIcon, 
  Info,
  AlertCircle,
  CheckCircle2,
  Clock,
  Database,
  ExternalLink,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Columns,
  X
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { List as WindowList, RowComponentProps } from 'react-window';
import { AutoSizer } from 'react-virtualized-auto-sizer';
import { Volume, FileEntry, DuplicateGroup } from './types';

// Fast Hashing Helper
async function calculateFastHash(file: File): Promise<string> {
  const CHUNK_SIZE = 16 * 1024; // 16KB
  const size = file.size;
  
  if (size === 0) return 'empty';

  const chunks: ArrayBuffer[] = [];
  
  // Start
  chunks.push(await file.slice(0, CHUNK_SIZE).arrayBuffer());
  
  // Middle
  if (size > CHUNK_SIZE * 2) {
    const mid = Math.floor(size / 2);
    chunks.push(await file.slice(mid, mid + CHUNK_SIZE).arrayBuffer());
  }
  
  // End
  if (size > CHUNK_SIZE) {
    chunks.push(await file.slice(size - CHUNK_SIZE, size).arrayBuffer());
  }

  // Combine and hash
  const combined = new Uint8Array(chunks.reduce((acc, c) => acc + c.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(new Uint8Array(chunk), offset);
    offset += chunk.byteLength;
  }

  const hashBuffer = await crypto.subtle.digest('SHA-1', combined);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('') + '-' + size;
}

async function generateThumbnail(file: File): Promise<string | null> {
  if (!file.type.startsWith('image/')) return null;
  
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const MAX_WIDTH = 120;
        const MAX_HEIGHT = 120;
        let width = img.width;
        let height = img.height;

        if (width > height) {
          if (width > MAX_WIDTH) {
            height *= MAX_WIDTH / width;
            width = MAX_WIDTH;
          }
        } else {
          if (height > MAX_HEIGHT) {
            width *= MAX_HEIGHT / height;
            height = MAX_HEIGHT;
          }
        }

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx?.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.6));
      };
      img.onerror = () => resolve(null);
      img.src = e.target?.result as string;
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

async function generateTextSnippet(file: File): Promise<string | null> {
  const textExtensions = ['.txt', '.md', '.js', '.ts', '.json', '.html', '.css', '.py', '.c', '.cpp', '.rs', '.go'];
  const isText = file.type.startsWith('text/') || textExtensions.some(ext => file.name.toLowerCase().endsWith(ext));
  
  if (!isText || file.size > 1024 * 1024) return null;

  try {
    const text = await file.text();
    const lines = text.split('\n');
    if (lines.length <= 6) return text;
    
    const firstThree = lines.slice(0, 3).join('\n');
    const lastThree = lines.slice(-3).join('\n');
    return `${firstThree}\n...\n${lastThree}`;
  } catch (err) {
    return null;
  }
}

export default function App() {
  const [volumes, setVolumes] = useState<Volume[]>([]);
  const [selectedVolume, setSelectedVolume] = useState<Volume | null>(null);
  const [duplicates, setDuplicates] = useState<DuplicateGroup[]>([]);
  const [isIndexing, setIsIndexing] = useState(false);
  const [indexingProgress, setIndexingProgress] = useState({ current: 0, total: 0, name: '' });
  const [viewMode, setViewMode] = useState<'volumes' | 'duplicates'>('volumes');
  const [viewType, setViewType] = useState<'list' | 'grid'>('list');
  const [searchQuery, setSearchQuery] = useState('');
  const [showOnlyFolderDuplicates, setShowOnlyFolderDuplicates] = useState(false);
  const [sortBy, setSortBy] = useState<'size' | 'name' | 'count'>('size');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [volumeSortBy, setVolumeSortBy] = useState<'name' | 'size'>('name');
  const [volumeSortOrder, setVolumeSortOrder] = useState<'asc' | 'desc'>('asc');
  const [comparisonPair, setComparisonPair] = useState<{ left: FileEntry, right: FileEntry } | null>(null);

  const fetchVolumes = useCallback(async () => {
    try {
      const res = await fetch('/api/volumes');
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Server error: ${res.status} ${text}`);
      }
      const data = await res.json();
      setVolumes(data);
    } catch (err: any) {
      console.error('Failed to fetch volumes', err);
    }
  }, []);

  const fetchDuplicates = useCallback(async () => {
    try {
      const res = await fetch('/api/duplicates');
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Server error: ${res.status} ${text}`);
      }
      const data = await res.json();
      setDuplicates(data);
    } catch (err: any) {
      console.error('Failed to fetch duplicates', err);
    }
  }, []);

  useEffect(() => {
    fetchVolumes();
    fetchDuplicates();
  }, [fetchVolumes, fetchDuplicates]);

  const handleIndexVolume = async (existingVolumeId?: string) => {
    if (isIndexing) return;

    const input = document.createElement('input');
    input.type = 'file';
    // @ts-ignore
    input.webkitdirectory = true;
    // @ts-ignore
    input.directory = true;
    input.multiple = true;
    input.style.position = 'fixed';
    input.style.top = '-100px';
    input.style.left = '-100px';
    input.style.opacity = '0';
    document.body.appendChild(input);

    const cleanup = () => {
      if (input.parentNode) {
        document.body.removeChild(input);
      }
    };

    input.onchange = async (e: any) => {
      const filesList: FileList = e.target.files;
      if (!filesList || filesList.length === 0) {
        cleanup();
        return;
      }

      setIsIndexing(true);
      const volumeId = existingVolumeId || crypto.randomUUID();
      const firstPath = filesList[0].webkitRelativePath;
      const volumeName = firstPath.split('/')[0] || 'New Volume';

      const filesData: any[] = [];
      const total = filesList.length;

      try {
        for (let i = 0; i < filesList.length; i++) {
          const file = filesList[i];
          const path = file.webkitRelativePath;
          const name = file.name;
          
          setIndexingProgress({ 
            current: i + 1, 
            total, 
            name 
          });

          const hash = await calculateFastHash(file);
          const thumbnail = await generateThumbnail(file);
          const previewText = await generateTextSnippet(file);
          
          const pathParts = path.split('/');
          pathParts.pop();
          const parentPath = pathParts.join('/');

          filesData.push({
            name,
            path,
            isDirectory: false,
            parentPath: parentPath || null,
            size: file.size,
            hash,
            thumbnail,
            previewText
          });
        }

        const response = await fetch('/api/volumes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: volumeId, name: volumeName, files: filesData })
        });

        if (!response.ok) {
          throw new Error('Failed to save volume data');
        }

        await fetchVolumes();
        await fetchDuplicates();
        setIsIndexing(false);
        setIndexingProgress({ current: 0, total: 0, name: '' });
      } catch (err) {
        console.error('Indexing failed', err);
        setIsIndexing(false);
        alert('Indexing failed. Please try again.');
      } finally {
        cleanup();
      }
    };

    // Trigger click with a small delay to ensure DOM attachment
    setTimeout(() => {
      input.click();
    }, 50);
  };

  const handleDeleteVolume = async (id: string) => {
    if (!confirm('Are you sure you want to remove this volume index?')) return;
    try {
      const res = await fetch(`/api/volumes/${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Failed to delete volume');
      fetchVolumes();
      fetchDuplicates();
      if (selectedVolume?.id === id) setSelectedVolume(null);
    } catch (err) {
      console.error('Delete failed', err);
      alert('Failed to delete volume index');
    }
  };

  const formatSize = (bytes: number) => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  return (
    <div className="flex h-screen bg-gray-50 text-gray-900 font-sans selection:bg-blue-100 overflow-hidden">
      {/* Sidebar */}
      <aside className="w-72 bg-white border-r border-gray-200 flex flex-col shrink-0">
        <div className="p-6 flex items-center gap-3 border-b border-gray-100">
          <div className="p-2 bg-blue-600 rounded-lg text-white">
            <Database size={20} />
          </div>
          <h1 className="text-xl font-bold tracking-tight text-gray-900">VolumeVault</h1>
        </div>

        <nav className="flex-1 overflow-y-auto py-4">
          <div className="px-4 mb-6">
            <button 
              onClick={() => { setViewMode('duplicates'); setSelectedVolume(null); }}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-semibold transition-all ${viewMode === 'duplicates' && !selectedVolume ? 'bg-blue-50 text-blue-700 shadow-sm' : 'text-gray-600 hover:bg-gray-50'}`}
            >
              <RefreshCw size={18} className={viewMode === 'duplicates' && !selectedVolume ? 'text-blue-600' : 'text-gray-400'} />
              Duplicate Finder
            </button>
          </div>

          <div className="px-4 mb-2">
            <h2 className="text-[10px] font-bold text-gray-400 uppercase tracking-widest px-3 mb-2">Indexed Volumes</h2>
            <div className="space-y-1">
              {volumes.map(volume => (
                <button 
                  key={volume.id}
                  onClick={() => { setSelectedVolume(volume); setViewMode('volumes'); }}
                  className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-all group ${selectedVolume?.id === volume.id ? 'bg-blue-50 text-blue-700 shadow-sm' : 'text-gray-600 hover:bg-gray-50'}`}
                >
                  <HardDrive size={16} className={selectedVolume?.id === volume.id ? 'text-blue-600' : 'text-gray-400'} />
                  <span className="truncate flex-1 text-left">{volume.name}</span>
                  <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                    <RefreshCw 
                      size={12} 
                      className="text-gray-400 hover:text-blue-600" 
                      onClick={(e) => { e.stopPropagation(); handleIndexVolume(volume.id); }}
                    />
                    <Trash2 
                      size={12} 
                      className="text-gray-400 hover:text-red-600" 
                      onClick={(e) => { e.stopPropagation(); handleDeleteVolume(volume.id); }}
                    />
                  </div>
                </button>
              ))}
              {volumes.length === 0 && (
                <div className="px-3 py-4 text-xs text-gray-400 italic text-center border border-dashed border-gray-200 rounded-lg mx-1">
                  No volumes indexed
                </div>
              )}
            </div>
          </div>
        </nav>

        <div className="p-4 border-t border-gray-100">
          <button 
            onClick={() => handleIndexVolume()}
            disabled={isIndexing}
            className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-blue-600 text-white rounded-lg font-semibold hover:bg-blue-700 transition-colors shadow-sm disabled:opacity-50"
          >
            <Database size={16} />
            {isIndexing ? 'Indexing...' : 'Index New Volume'}
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 flex flex-col bg-white overflow-hidden">
        {/* Header */}
        <header className="h-16 border-b border-gray-200 flex items-center justify-between px-8 bg-white/80 backdrop-blur-sm sticky top-0 z-10">
          <div className="flex items-center gap-6">
            <h2 className="text-lg font-bold text-gray-800">
              {selectedVolume ? selectedVolume.name : (viewMode === 'duplicates' ? 'Duplicate Finder' : 'Welcome')}
            </h2>
            
            {selectedVolume && (
              <div className="flex items-center gap-1 bg-gray-100 rounded-lg p-1">
                <button 
                  onClick={() => setViewType('list')}
                  className={`p-1.5 rounded-md transition-all ${viewType === 'list' ? 'bg-white shadow-sm text-blue-600' : 'text-gray-500 hover:text-gray-700'}`}
                  title="List View"
                >
                  <ListIcon size={16} />
                </button>
                <button 
                  onClick={() => setViewType('grid')}
                  className={`p-1.5 rounded-md transition-all ${viewType === 'grid' ? 'bg-white shadow-sm text-blue-600' : 'text-gray-500 hover:text-gray-700'}`}
                  title="Grid View"
                >
                  <LayoutGrid size={16} />
                </button>
              </div>
            )}

            {viewMode === 'duplicates' && !selectedVolume && (
              <div className="flex items-center gap-4">
                <label className="flex items-center gap-2 text-xs font-semibold text-gray-600 cursor-pointer bg-gray-100 px-3 py-1.5 rounded-lg hover:bg-gray-200 transition-colors">
                  <input 
                    type="checkbox" 
                    checked={showOnlyFolderDuplicates}
                    onChange={(e) => setShowOnlyFolderDuplicates(e.target.checked)}
                    className="w-3.5 h-3.5 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                  />
                  Folders Only
                </label>
              </div>
            )}
          </div>

          <div className="flex items-center gap-4">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
              <input 
                type="text"
                placeholder="Search indexed files..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-10 pr-4 py-2 bg-gray-100 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20 w-80 transition-all border border-transparent focus:border-blue-500/30"
              />
            </div>
          </div>
        </header>

        {/* Content Area */}
        <div className="flex-1 overflow-hidden flex flex-col">
          {isIndexing && (
            <div className="m-6 p-4 bg-blue-50 border border-blue-100 rounded-xl flex items-center gap-4 animate-pulse">
              <RefreshCw className="animate-spin text-blue-600" size={20} />
              <div className="flex-1">
                <div className="text-sm font-bold text-blue-900">Indexing volume...</div>
                <div className="text-xs text-blue-700 truncate">Processing: {indexingProgress.name}</div>
              </div>
              <div className="text-xs font-mono font-bold text-blue-600 bg-blue-100 px-2 py-1 rounded">
                {indexingProgress.current} / {indexingProgress.total}
              </div>
            </div>
          )}

          <div className="flex-1 overflow-y-auto">
            {selectedVolume ? (
              <div className="h-full flex flex-col">
                <div className="px-8 py-4 bg-gray-50/50 border-b border-gray-100 flex items-center justify-between">
                  <div className="flex items-center gap-6 text-xs font-medium text-gray-500">
                    <div className="flex items-center gap-1.5">
                      <File size={14} />
                      {selectedVolume.total_files} files
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Database size={14} />
                      {formatSize(selectedVolume.total_size)}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Clock size={14} />
                      Indexed {new Date(selectedVolume.indexed_at).toLocaleDateString()}
                    </div>
                  </div>
                  
                  <div className="flex items-center gap-2">
                    <select 
                      value={volumeSortBy}
                      onChange={(e) => setVolumeSortBy(e.target.value as any)}
                      className="text-xs font-semibold text-gray-600 bg-white border border-gray-200 rounded-lg px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500/20 cursor-pointer"
                    >
                      <option value="name">Sort by Name</option>
                      <option value="size">Sort by Size</option>
                    </select>
                    <button 
                      onClick={() => setVolumeSortOrder(prev => prev === 'asc' ? 'desc' : 'asc')}
                      className="p-1.5 bg-white border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors text-gray-500"
                    >
                      {volumeSortOrder === 'asc' ? <ArrowUp size={14} /> : <ArrowDown size={14} />}
                    </button>
                  </div>
                </div>
                <div className="flex-1">
                  <VolumeFileList 
                    volumeId={selectedVolume.id} 
                    formatSize={formatSize} 
                    sortBy={volumeSortBy}
                    sortOrder={volumeSortOrder}
                    viewType={viewType}
                  />
                </div>
              </div>
            ) : viewMode === 'duplicates' ? (
              <div className="p-8 max-w-6xl mx-auto w-full">
                <div className="flex items-center justify-between mb-8">
                  <h2 className="text-2xl font-bold text-gray-900">Duplicate Groups</h2>
                  <div className="flex items-center gap-3">
                    <div className="flex items-center gap-1 bg-gray-100 p-1 rounded-lg">
                      <button 
                        onClick={() => { setSortBy('size'); setSortOrder('desc'); }}
                        className={`px-4 py-1.5 text-xs font-bold rounded-md transition-all ${sortBy === 'size' ? 'bg-white shadow-sm text-blue-600' : 'text-gray-500 hover:text-gray-700'}`}
                      >
                        Size
                      </button>
                      <button 
                        onClick={() => { setSortBy('count'); setSortOrder('desc'); }}
                        className={`px-4 py-1.5 text-xs font-bold rounded-md transition-all ${sortBy === 'count' ? 'bg-white shadow-sm text-blue-600' : 'text-gray-500 hover:text-gray-700'}`}
                      >
                        Count
                      </button>
                      <button 
                        onClick={() => { setSortBy('name'); setSortOrder('asc'); }}
                        className={`px-4 py-1.5 text-xs font-bold rounded-md transition-all ${sortBy === 'name' ? 'bg-white shadow-sm text-blue-600' : 'text-gray-500 hover:text-gray-700'}`}
                      >
                        Name
                      </button>
                    </div>
                    <button 
                      onClick={() => setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc')}
                      className="p-2 bg-gray-100 rounded-lg hover:bg-gray-200 transition-colors text-gray-600"
                    >
                      {sortOrder === 'asc' ? <ArrowUp size={18} /> : <ArrowDown size={18} />}
                    </button>
                  </div>
                </div>

                <div className="space-y-6">
                  {duplicates
                    .filter(group => !showOnlyFolderDuplicates || group.is_directory)
                    .sort((a, b) => {
                      let comparison = 0;
                      if (sortBy === 'size') {
                        comparison = a.size - b.size;
                      } else if (sortBy === 'count') {
                        comparison = a.instances.length - b.instances.length;
                      } else if (sortBy === 'name') {
                        const nameA = a.instances[0]?.name || '';
                        const nameB = b.instances[0]?.name || '';
                        comparison = nameA.localeCompare(nameB);
                      }
                      return sortOrder === 'asc' ? comparison : -comparison;
                    })
                    .map((group) => (
                    <div key={group.hash} className={`bg-white border rounded-xl overflow-hidden shadow-sm hover:shadow-md transition-shadow ${group.is_directory ? 'border-amber-200' : 'border-gray-200'}`}>
                      <div className={`px-6 py-3 flex items-center justify-between border-b ${group.is_directory ? 'bg-amber-50/50 border-amber-100' : 'bg-gray-50 border-gray-100'}`}>
                        <div className="flex items-center gap-4">
                          <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-1 rounded ${group.is_directory ? 'bg-amber-100 text-amber-700' : 'bg-blue-100 text-blue-700'}`}>
                            {group.is_directory ? 'Folder Duplicate' : 'File Duplicate'}
                          </span>
                          <span className="text-sm font-bold text-gray-700">
                            {formatSize(group.size)}
                          </span>
                          <span className="text-xs font-mono text-gray-400">
                            {group.hash.substring(0, 12)}
                          </span>
                        </div>
                        <div className="flex items-center gap-4">
                          {group.is_directory && group.instances.length >= 2 && (
                            <button 
                              onClick={() => setComparisonPair({ left: group.instances[0], right: group.instances[1] })}
                              className="flex items-center gap-2 px-4 py-1.5 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors text-xs font-bold shadow-sm"
                            >
                              <Columns size={14} />
                              Compare Folders
                            </button>
                          )}
                          <span className="text-xs font-bold text-gray-500 bg-white px-2 py-1 rounded border border-gray-100">
                            {group.instances.length} instances
                          </span>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 divide-x divide-gray-100">
                        {group.instances.map((instance) => (
                          <div key={instance.id} className="p-6 hover:bg-gray-50 transition-colors">
                            <div className="flex items-center gap-3 mb-3">
                              {instance.is_directory ? (
                                <Folder className="text-amber-500" size={20} />
                              ) : (
                                <File className="text-blue-500" size={20} />
                              )}
                              <div className="font-bold text-gray-800 truncate flex-1">{instance.name}</div>
                            </div>
                            <div className="text-xs text-gray-500 space-y-2 ml-8">
                              <div className="flex items-center gap-2">
                                <HardDrive size={14} className="text-gray-400" />
                                <span className="font-semibold text-gray-600">{instance.volume_name}</span>
                              </div>
                              <div className="flex items-center gap-2 truncate">
                                <Folder size={14} className="text-gray-400" />
                                <span className="truncate">{instance.path}</span>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                  {duplicates.length === 0 && (
                    <div className="py-32 flex flex-col items-center justify-center text-gray-400 bg-gray-50 rounded-3xl border-2 border-dashed border-gray-200">
                      <CheckCircle2 size={64} strokeWidth={1} className="mb-4 text-green-500/30" />
                      <p className="text-xl font-bold text-gray-600">No duplicates detected</p>
                      <p className="text-sm mt-1">Your indexed volumes are perfectly organized!</p>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="h-full flex flex-col items-center justify-center p-12 text-center">
                <div className="w-24 h-24 bg-blue-50 rounded-3xl flex items-center justify-center text-blue-600 mb-8 shadow-inner">
                  <Database size={48} strokeWidth={1.5} />
                </div>
                <h1 className="text-4xl font-black text-gray-900 mb-4 tracking-tight">Welcome to VolumeVault</h1>
                <p className="text-gray-500 max-w-md text-lg leading-relaxed mb-10">
                  Select a volume from the sidebar to browse its contents, or use the Duplicate Finder to clean up your storage.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 w-full max-w-lg">
                  <button 
                    onClick={() => handleIndexVolume()}
                    className="flex flex-col items-center gap-4 p-6 bg-white border border-gray-200 rounded-2xl hover:border-blue-500 hover:shadow-xl transition-all group"
                  >
                    <div className="p-3 bg-blue-50 rounded-xl text-blue-600 group-hover:bg-blue-600 group-hover:text-white transition-colors">
                      <Database size={24} />
                    </div>
                    <div>
                      <div className="font-bold text-gray-900">Index Volume</div>
                      <div className="text-xs text-gray-500 mt-1">Add a new drive to the database</div>
                    </div>
                  </button>
                  <button 
                    onClick={() => setViewMode('duplicates')}
                    className="flex flex-col items-center gap-4 p-6 bg-white border border-gray-200 rounded-2xl hover:border-amber-500 hover:shadow-xl transition-all group"
                  >
                    <div className="p-3 bg-amber-50 rounded-xl text-amber-600 group-hover:bg-amber-600 group-hover:text-white transition-colors">
                      <RefreshCw size={24} />
                    </div>
                    <div>
                      <div className="font-bold text-gray-900">Find Duplicates</div>
                      <div className="text-xs text-gray-500 mt-1">Scan for redundant files and folders</div>
                    </div>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </main>

      <AnimatePresence>
        {comparisonPair && (
          <ComparisonOverlay 
            pair={comparisonPair} 
            onClose={() => setComparisonPair(null)} 
            formatSize={formatSize}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

function ComparisonOverlay({ 
  pair, 
  onClose, 
  formatSize 
}: { 
  pair: { left: FileEntry, right: FileEntry }, 
  onClose: () => void,
  formatSize: (b: number) => string
}) {
  return (
    <motion.div 
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-[60] bg-gray-900/60 backdrop-blur-sm flex items-center justify-center p-8"
      onClick={onClose}
    >
      <motion.div 
        initial={{ scale: 0.98, opacity: 0, y: 20 }}
        animate={{ scale: 1, opacity: 1, y: 0 }}
        exit={{ scale: 0.98, opacity: 0, y: 20 }}
        className="bg-white w-full h-full rounded-3xl shadow-2xl flex flex-col overflow-hidden border border-white/20"
        onClick={e => e.stopPropagation()}
      >
        <div className="px-8 py-5 border-b border-gray-100 flex items-center justify-between bg-white">
          <div className="flex items-center gap-4">
            <div className="p-2.5 bg-blue-50 text-blue-600 rounded-xl">
              <Columns size={24} />
            </div>
            <div>
              <h2 className="text-xl font-bold text-gray-900 tracking-tight">Side-by-Side Comparison</h2>
              <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mt-0.5">Comparing duplicate folders across volumes</p>
            </div>
          </div>
          <button 
            onClick={onClose}
            className="p-2.5 hover:bg-gray-100 rounded-full transition-all text-gray-400 hover:text-gray-600"
          >
            <X size={24} />
          </button>
        </div>

        <div className="flex-1 flex divide-x divide-gray-100 min-h-0">
          {/* Left Side */}
          <div className="flex-1 flex flex-col min-h-0 bg-white">
            <div className="p-6 bg-gray-50/50 border-b border-gray-100">
              <div className="flex items-center gap-3 text-sm font-bold text-gray-800 mb-2">
                <div className="w-8 h-8 rounded-lg bg-blue-600 text-white flex items-center justify-center">
                  <HardDrive size={16} />
                </div>
                <div className="flex flex-col">
                  <span className="text-[10px] text-blue-600 uppercase tracking-widest font-black">Source A</span>
                  {pair.left.volume_name}
                </div>
              </div>
              <div className="text-[11px] font-mono text-gray-400 bg-white px-3 py-1.5 rounded-lg border border-gray-200 truncate" title={pair.left.path}>
                {pair.left.path}
              </div>
            </div>
            <div className="flex-1 min-h-0">
              <VolumeFileList 
                volumeId={pair.left.volume_id} 
                formatSize={formatSize} 
                sortBy="name" 
                sortOrder="asc"
                highlightPath={pair.left.path}
                initialOpenPath={pair.left.path}
              />
            </div>
          </div>

          {/* Right Side */}
          <div className="flex-1 flex flex-col min-h-0 bg-white">
            <div className="p-6 bg-gray-50/50 border-b border-gray-100">
              <div className="flex items-center gap-3 text-sm font-bold text-gray-800 mb-2">
                <div className="w-8 h-8 rounded-lg bg-emerald-600 text-white flex items-center justify-center">
                  <HardDrive size={16} />
                </div>
                <div className="flex flex-col">
                  <span className="text-[10px] text-emerald-600 uppercase tracking-widest font-black">Source B</span>
                  {pair.right.volume_name}
                </div>
              </div>
              <div className="text-[11px] font-mono text-gray-400 bg-white px-3 py-1.5 rounded-lg border border-gray-200 truncate" title={pair.right.path}>
                {pair.right.path}
              </div>
            </div>
            <div className="flex-1 min-h-0">
              <VolumeFileList 
                volumeId={pair.right.volume_id} 
                formatSize={formatSize} 
                sortBy="name" 
                sortOrder="asc"
                highlightPath={pair.right.path}
                initialOpenPath={pair.right.path}
              />
            </div>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}

interface TreeItem extends FileEntry {
  children?: TreeItem[];
  depth: number;
  isOpen: boolean;
}

function VolumeFileList({ 
  volumeId, 
  formatSize, 
  sortBy, 
  sortOrder,
  viewType = 'list',
  highlightPath,
  initialOpenPath
}: { 
  volumeId: string, 
  formatSize: (b: number) => string,
  sortBy: 'name' | 'size',
  sortOrder: 'asc' | 'desc',
  viewType?: 'list' | 'grid',
  highlightPath?: string,
  initialOpenPath?: string
}) {
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [openFolders, setOpenFolders] = useState<Set<string>>(() => {
    const initial = new Set(['']);
    if (initialOpenPath) {
      // Add all parent paths to openFolders
      const parts = initialOpenPath.split('/');
      let current = '';
      parts.forEach((part, idx) => {
        if (idx === parts.length - 1 && !initialOpenPath.endsWith('/')) return; // Don't open the target if it's a file
        if (current) current += '/' + part;
        else current = part;
        initial.add(current);
      });
      
      // If it's a directory, we might want to open it too
      // But usually we just want to see it in its parent
      // Let's open it if it's explicitly in the files list as a directory
    }
    return initial;
  });

  useEffect(() => {
    setLoading(true);
    fetch(`/api/volumes/${volumeId}`)
      .then(res => res.json())
      .then(data => {
        setFiles(data.files || []);
        
        // If we have an initialOpenPath that is a directory, ensure it's open
        if (initialOpenPath) {
          const isDir = data.files?.some((f: FileEntry) => f.path === initialOpenPath && f.is_directory);
          if (isDir) {
            setOpenFolders(prev => {
              const next = new Set(prev);
              next.add(initialOpenPath);
              return next;
            });
          }
        }
        
        setLoading(false);
      })
      .catch(err => {
        console.error('Failed to fetch volume detail', err);
        setLoading(false);
      });
  }, [volumeId]);

  const toggleFolder = (path: string) => {
    setOpenFolders(prev => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  // Build tree and flatten it for virtualization
  const visibleItems = React.useMemo(() => {
    if (files.length === 0) return [];

    const buildTree = (parentPath: string | null, depth: number): TreeItem[] => {
      const children = files.filter(f => f.parent_path === parentPath);
      
      // Sort children: Folders first, then by selected criteria
      children.sort((a, b) => {
        if (a.is_directory && !b.is_directory) return -1;
        if (!a.is_directory && b.is_directory) return 1;

        let res = 0;
        if (sortBy === 'name') {
          res = a.name.localeCompare(b.name);
        } else {
          res = a.size - b.size;
        }
        return sortOrder === 'asc' ? res : -res;
      });

      return children.map(f => ({
        ...f,
        depth,
        isOpen: openFolders.has(f.path),
        children: f.is_directory ? buildTree(f.path, depth + 1) : undefined
      }));
    };

    const tree = buildTree(null, 0);

    const flatten = (nodes: TreeItem[]): TreeItem[] => {
      const result: TreeItem[] = [];
      for (const node of nodes) {
        result.push(node);
        if (node.is_directory && node.isOpen && node.children) {
          result.push(...flatten(node.children));
        }
      }
      return result;
    };

    return flatten(tree);
  }, [files, openFolders, sortBy, sortOrder]);

  if (loading) return (
    <div className="flex flex-col items-center justify-center h-full text-gray-400">
      <RefreshCw className="animate-spin mb-2" />
      <p>Loading metadata...</p>
    </div>
  );

  if (files.length === 0) return (
    <div className="flex flex-col items-center justify-center h-full text-gray-400">
      <Info className="mb-2" />
      <p>No files found in this volume index.</p>
    </div>
  );

  const Row = ({ index, style }: RowComponentProps) => {
    const item = visibleItems[index];
    if (!item) return null;
    const isHighlighted = highlightPath === item.path;

    return (
      <div 
        style={style} 
        className={`flex items-center px-8 hover:bg-gray-50 transition-colors border-b border-gray-100 group ${item.is_directory ? 'cursor-pointer' : ''} ${isHighlighted ? 'bg-blue-50 border-blue-100' : ''}`}
        onClick={() => item.is_directory && toggleFolder(item.path)}
      >
        <div className="flex-1 flex items-center gap-4 min-w-0" style={{ paddingLeft: `${item.depth * 24}px` }}>
          <div className="flex items-center gap-3 min-w-0 flex-1">
            {item.is_directory ? (
              <div className="flex items-center gap-2">
                <div className="p-1 hover:bg-gray-200 rounded transition-colors">
                  {item.isOpen ? <ChevronDown size={14} className="text-gray-500" /> : <ChevronRight size={14} className="text-gray-500" />}
                </div>
                <Folder className="text-amber-500 shrink-0" size={20} fill="currentColor" fillOpacity={0.2} />
              </div>
            ) : (
              <div className="flex items-center gap-2 pl-6">
                {item.thumbnail ? (
                  <div className="w-10 h-10 rounded-lg border border-gray-200 overflow-hidden shrink-0 bg-gray-50 shadow-sm group-hover:shadow-md transition-shadow">
                    <img 
                      src={item.thumbnail} 
                      className="w-full h-full object-cover" 
                      referrerPolicy="no-referrer"
                      alt=""
                    />
                  </div>
                ) : (
                  <div className="w-10 h-10 rounded-lg bg-gray-100 flex items-center justify-center shrink-0 text-gray-400 border border-gray-200">
                    <File size={20} />
                  </div>
                )}
              </div>
            )}
            <div className="flex flex-col min-w-0">
              <span className={`text-sm truncate ${item.is_directory ? 'font-bold text-gray-800' : 'font-semibold text-gray-700'}`}>
                {item.name}
              </span>
              {item.preview_text && (
                <span className="text-[10px] text-gray-400 font-mono leading-tight truncate opacity-80 mt-0.5 max-w-md">
                  {item.preview_text.split('\n').filter(l => l.trim()).join(' • ')}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="w-32 text-right text-xs font-bold text-gray-500 px-4">
          {item.is_directory ? (item.item_count ? `${item.item_count} items` : '--') : formatSize(item.size)}
        </div>

        <div className="w-48 text-xs text-gray-400 font-mono truncate px-4 opacity-0 group-hover:opacity-100 transition-opacity">
          {item.path}
        </div>

        <div className="w-24 text-right">
          {item.hash ? (
            <span className="text-[10px] font-bold font-mono bg-gray-100 text-gray-500 px-2 py-0.5 rounded-full border border-gray-200">
              {item.hash.substring(0, 6)}
            </span>
          ) : (
            <span className="text-xs text-gray-300 italic">--</span>
          )}
        </div>
      </div>
    );
  };

  if (viewType === 'grid') {
    // For grid view, we'll show a flat list of items in the current open folders
    // or just the top level if it's a volume view.
    // Actually, let's show all files but styled as a grid.
    return (
      <div className="p-8 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-8 gap-8 overflow-y-auto h-full bg-gray-50/30">
        {files.filter(f => !f.is_directory || openFolders.has(f.parent_path || '')).map(item => (
          <motion.div 
            key={item.id}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            onClick={() => item.is_directory && toggleFolder(item.path)}
            className={`flex flex-col items-center p-4 rounded-2xl transition-all cursor-pointer group relative ${highlightPath === item.path ? 'bg-blue-50 ring-2 ring-blue-500/20 border-blue-200 shadow-sm' : 'hover:bg-white hover:shadow-xl border-transparent border hover:border-gray-100'}`}
          >
            <div className="w-full aspect-square mb-4 flex items-center justify-center relative">
              {item.is_directory ? (
                <div className="relative transform group-hover:scale-110 transition-transform">
                  <Folder className="text-amber-500" size={80} fill="currentColor" fillOpacity={0.2} />
                  {item.item_count && (
                    <span className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 bg-amber-600/10 text-amber-700 text-[10px] font-black px-2 py-0.5 rounded-full">
                      {item.item_count}
                    </span>
                  )}
                </div>
              ) : item.thumbnail ? (
                <div className="w-full h-full rounded-xl overflow-hidden shadow-sm border border-gray-200 group-hover:shadow-md transition-all transform group-hover:scale-105">
                  <img src={item.thumbnail} className="w-full h-full object-cover" referrerPolicy="no-referrer" alt="" />
                </div>
              ) : (
                <div className="w-full h-full bg-gray-100 rounded-2xl flex items-center justify-center text-gray-400 border border-gray-200 group-hover:bg-gray-200 transition-colors">
                  <File size={48} strokeWidth={1.5} />
                </div>
              )}
            </div>
            <div className="text-center w-full">
              <div className="text-sm font-bold text-gray-800 truncate px-1 group-hover:text-blue-600 transition-colors" title={item.name}>
                {item.name}
              </div>
              <div className="text-[10px] font-black text-gray-400 mt-1 uppercase tracking-wider">
                {item.is_directory ? 'Folder' : formatSize(item.size)}
              </div>
            </div>
          </motion.div>
        ))}
      </div>
    );
  }

  return (
    <div className="h-full w-full bg-white">
      <div className="flex items-center px-8 py-2 border-b border-gray-100 text-[10px] font-black text-gray-400 uppercase tracking-widest bg-gray-50/50">
        <div className="flex-1">Name</div>
        <div className="w-32 text-right">Size</div>
        <div className="w-48 px-4">Path</div>
        <div className="w-24 text-right">Hash</div>
      </div>
      <div className="flex-1 min-h-0 relative">
        <AutoSizer
          renderProp={({ height, width }) => (
            <WindowList
              style={{ height: height || 0, width: width || 0 }}
              rowCount={visibleItems.length}
              rowHeight={64}
              rowComponent={Row}
              rowProps={{}}
            />
          )}
        />
      </div>
    </div>
  );
}
