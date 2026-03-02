export interface Volume {
  id: string;
  name: string;
  indexed_at: string;
  total_files: number;
  total_size: number;
  files?: FileEntry[];
}

export interface FileEntry {
  id: string;
  volume_id: string;
  path: string;
  name: string;
  size: number;
  hash: string | null;
  is_directory: boolean;
  parent_path: string | null;
  volume_name?: string;
  item_count?: number;
  thumbnail?: string;
  preview_text?: string;
}

export interface DuplicateGroup {
  hash: string;
  size: number;
  is_directory: boolean;
  item_count?: number;
  instances: FileEntry[];
}
