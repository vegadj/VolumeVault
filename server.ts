import express from "express";
import { createServer as createViteServer } from "vite";
import Database from "better-sqlite3";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const db = new Database(process.env.DATABASE_PATH || "volumes.db");

// Initialize Database
db.exec(`
  CREATE TABLE IF NOT EXISTS volumes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    indexed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    total_files INTEGER DEFAULT 0,
    total_size INTEGER DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY,
    volume_id TEXT NOT NULL,
    path TEXT NOT NULL,
    name TEXT NOT NULL,
    size INTEGER NOT NULL,
    hash TEXT,
    is_directory BOOLEAN DEFAULT 0,
    parent_path TEXT,
    thumbnail TEXT,
    preview_text TEXT,
    FOREIGN KEY (volume_id) REFERENCES volumes(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_files_hash ON files(hash);
  CREATE INDEX IF NOT EXISTS idx_files_volume ON files(volume_id);
  
  -- Ensure item_count exists
  PRAGMA table_info(files);
`);

try {
  db.exec("ALTER TABLE files ADD COLUMN item_count INTEGER DEFAULT 0");
} catch (e) {}

try {
  db.exec("ALTER TABLE files ADD COLUMN thumbnail TEXT");
} catch (e) {}

try {
  db.exec("ALTER TABLE files ADD COLUMN preview_text TEXT");
} catch (e) {}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: '50mb' }));

  // API Routes
  app.get("/api/health", (req, res) => {
    res.json({ status: "ok", database: !!db });
  });

  app.get("/api/volumes", (req, res) => {
    try {
      const volumes = db.prepare("SELECT * FROM volumes ORDER BY indexed_at DESC").all();
      res.json(volumes);
    } catch (err: any) {
      console.error("Error fetching volumes:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/volumes/:id", (req, res) => {
    try {
      const volume = db.prepare("SELECT * FROM volumes WHERE id = ?").get(req.params.id);
      if (!volume) return res.status(404).json({ error: "Volume not found" });
      
      const files = db.prepare("SELECT * FROM files WHERE volume_id = ?").all(req.params.id);
      res.json({ ...volume, files });
    } catch (err: any) {
      console.error("Error fetching volume detail:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/volumes", (req, res) => {
    try {
      const { id, name, files } = req.body;
      
      const insertVolume = db.prepare("INSERT OR REPLACE INTO volumes (id, name, total_files, total_size) VALUES (?, ?, ?, ?)");
      const insertFile = db.prepare("INSERT INTO files (id, volume_id, path, name, size, hash, is_directory, parent_path, thumbnail, preview_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");

      const totalSize = files.reduce((acc: number, f: any) => acc + (f.size || 0), 0);

      const transaction = db.transaction((volumeData: any, fileData: any[]) => {
        insertVolume.run(volumeData.id, volumeData.name, fileData.length, volumeData.totalSize);
        db.prepare("DELETE FROM files WHERE volume_id = ?").run(volumeData.id);
        
        // Track directories to insert them explicitly
        const dirs = new Set<string>();
        
        for (const file of fileData) {
          const parentPath = file.parentPath || null;
          insertFile.run(
            `${volumeData.id}-${file.path}`,
            volumeData.id,
            file.path,
            file.name,
            file.size || 0,
            file.hash || null,
            0, // is_directory = false
            parentPath,
            file.thumbnail || null,
            file.previewText || null
          );
          
          // Collect parent paths
          if (file.parentPath) {
            let currentPath = file.parentPath;
            while (currentPath) {
              dirs.add(currentPath);
              const parts = currentPath.split('/');
              parts.pop();
              currentPath = parts.join('/');
            }
          }
        }

        // Insert directory entries
        for (const dirPath of dirs) {
          const name = dirPath.split('/').pop() || dirPath;
          const parts = dirPath.split('/');
          parts.pop();
          const parentPath = parts.join('/') || null;
          
          insertFile.run(
            `${volumeData.id}-${dirPath}`,
            volumeData.id,
            dirPath,
            name,
            0,
            null, // hash will be computed next
            1, // is_directory = true
            parentPath,
            null,
            null
          );
        }
      });

      transaction({ id, name, totalSize }, files);

      // Post-process: Compute folder hashes bottom-up
      computeFolderHashes(id);

      res.json({ success: true });
    } catch (err: any) {
      console.error("Error indexing volume:", err);
      res.status(500).json({ error: err.message });
    }
  });

  function computeFolderHashes(volumeId: string) {
    // Get all directories for this volume, ordered by path depth descending (bottom-up)
    const dirs = db.prepare(`
      SELECT path FROM files 
      WHERE volume_id = ? AND is_directory = 1 
      ORDER BY (LENGTH(path) - LENGTH(REPLACE(path, '/', ''))) DESC
    `).all(volumeId);

    const updateFolderMeta = db.prepare("UPDATE files SET hash = ?, size = ?, item_count = ? WHERE volume_id = ? AND path = ?");

    for (const dir of dirs as any[]) {
      // Get immediate children for hash calculation
      const children = db.prepare(`
        SELECT name, hash, size FROM files 
        WHERE volume_id = ? AND (parent_path = ? OR (parent_path IS NULL AND ? = ''))
        ORDER BY name ASC
      `).all(volumeId, dir.path, dir.path);

      // Calculate total size of all files inside this directory (recursive)
      const sizeResult = db.prepare(`
        SELECT SUM(size) as total, COUNT(*) as count FROM files 
        WHERE volume_id = ? AND path LIKE ? AND is_directory = 0
      `).get(volumeId, dir.path + '/%');
      
      const totalSize = (sizeResult as any).total || 0;
      const itemCount = (sizeResult as any).count || 0;

      if (children.length > 0) {
        const contentString = children
          .map((c: any) => `${c.name}:${c.hash || ''}`)
          .join('|');
        
        // Simple hash for the string
        let hash = 0;
        for (let i = 0; i < contentString.length; i++) {
          const char = contentString.charCodeAt(i);
          hash = ((hash << 5) - hash) + char;
          hash = hash & hash; // Convert to 32bit integer
        }
        updateFolderMeta.run(`dir-${Math.abs(hash).toString(16)}`, totalSize, itemCount, volumeId, dir.path);
      } else {
        // Empty folder
        updateFolderMeta.run('dir-empty', 0, 0, volumeId, dir.path);
      }
    }
  }

  app.delete("/api/volumes/:id", (req, res) => {
    try {
      const { id } = req.params;
      db.prepare("DELETE FROM files WHERE volume_id = ?").run(id);
      db.prepare("DELETE FROM volumes WHERE id = ?").run(id);
      res.json({ success: true });
    } catch (err: any) {
      console.error("Error deleting volume:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/duplicates", (req, res) => {
    try {
      // Find files/folders with same hash that appear more than once
      const duplicates = db.prepare(`
        SELECT hash, is_directory, COUNT(*) as count 
        FROM files 
        WHERE hash IS NOT NULL
        GROUP BY hash, is_directory
        HAVING count > 1
      `).all();

      const result = duplicates.map((dup: any) => {
        const instances = db.prepare(`
          SELECT f.*, v.name as volume_name 
          FROM files f 
          JOIN volumes v ON f.volume_id = v.id 
          WHERE f.hash = ? AND f.is_directory = ?
        `).all(dup.hash, dup.is_directory);
        
        return {
          hash: dup.hash,
          is_directory: dup.is_directory,
          size: instances[0].size || 0,
          item_count: instances[0].item_count || 0,
          instances
        };
      });

      res.json(result);
    } catch (err: any) {
      console.error("Error fetching duplicates:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.join(__dirname, "dist")));
    app.get("*", (req, res) => {
      res.sendFile(path.join(__dirname, "dist", "index.html"));
    });
  }
  
  // Global error handler
  app.use((err: any, req: any, res: any, next: any) => {
    console.error("Global error:", err);
    res.status(500).json({ error: "Internal server error", message: err.message });
  });

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
