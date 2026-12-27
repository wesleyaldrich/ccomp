import { useState, useEffect, useRef } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { invoke } from '@tauri-apps/api/core';
import { load } from '@tauri-apps/plugin-store'
import { VscNewFile, VscNewFolder, VscRefresh, VscTrash, VscFolderOpened } from 'react-icons/vsc';
import { FileItem } from './FileItem';
import { closeTabsForPath, handlePathRenamed, requestEditorFocus } from '../CodeEditor/fileActions';
import styles from './Explorer.module.css';

/* Initialize beberapa interface yang dipake */
export interface FileNode {
  name: string;
  path: string;
  is_dir: boolean;
  children: FileNode[] | null;
}

interface ExplorerProps {
  onSelectFile?: (filePath: string) => void;
}

interface ContextMenuState {
  x: number;
  y: number;
  node?: FileNode; // Node spesifik jika klik kanan dilakukan di atas file/folder
}

type ModalType = 'file' | 'folder' | 'rename' | 'delete' | null;

const STORE_FILE = 'ccomp_explorer.json';

export function Explorer({ onSelectFile }: ExplorerProps) {
  /* Simpan path folder yang lagi dibuka */
  const [workspacePath, setWorkspacePath] = useState<string>('');
  /* Simpan hierarki folder dan file  */
  const [fileTree, setFileTree] = useState<FileNode[]>([]);
  /* penanda data udah siap di load */
  const [isLoaded, setIsLoaded] = useState<boolean>(false);
  /* Simpan posisi (x,y) dari kursor pas klik kanan */
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  /* Simpan modal type yang lagi aktif */
  const [modalType, setModalType] = useState<ModalType>(null);
  const [inputName, setInputName] = useState<string>('');
  const [nodeToDelete, setNodeToDelete] = useState<FileNode | null>(null);
  const [nodeToRename, setNodeToRename] = useState<FileNode | null>(null);
  const [targetFolder, setTargetFolder] = useState<string>('');

  const chordActiveRef = useRef<boolean>(false);
  const chordTimeoutRef = useRef<number | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const modalInputRef = useRef<HTMLInputElement>(null);

  // 1. PERSISTENCE: Memuat workspacePath terakhir saat komponen di-mount
  useEffect(() => {
    async function loadSavedWorkspace() {
      try {
        const store = await load(STORE_FILE, { autoSave: false });
        const savedPath = await store.get<string>('workspacePath');

        if (savedPath) {
          setWorkspacePath(savedPath);
          // Muat ulang struktur folder dari disk lokal
          const data = await invoke<FileNode[]>('read_workspace_tree', { dirPath: savedPath });
          setFileTree(data);
        }
      } catch (err) {
        console.error('Failed to load workspace state from store:', err);
      } finally {
        setIsLoaded(true);
      }
    }

    void loadSavedWorkspace();
  }, []);

  // 2. PERSISTENCE: Menyimpan workspacePath ke disk setiap kali workspacePath berubah
  useEffect(() => {
    async function saveWorkspace() {
      if (!isLoaded) return;
      try {
        const store = await load(STORE_FILE, { autoSave: false });
        await store.set('workspacePath', workspacePath);
        await store.save();
      } catch (err) {
        console.error('Failed to save workspacePath to store:', err);
      }
    }

    void saveWorkspace();
  }, [workspacePath, isLoaded]);

  /* Auto-focus pas modal crate file / folder muncul (jadi gelap belakangnya*/
  useEffect(() => {
    if (modalType === 'file' || modalType === 'folder' || modalType === 'rename') {
      setTimeout(() => {
        modalInputRef.current?.focus();
        modalInputRef.current?.select();
      }, 50);
    }
  }, [modalType]);

  /* Reload isi folder agar tampilan sinkron dengan disk dimana dia baca workspace_tree ama setFileTree */
  async function refreshTree(path = workspacePath) {
    if (!path) return;
    try {
      const data = await invoke<FileNode[]>('read_workspace_tree', { dirPath: path });
      setFileTree(data);
    } catch (err) {
      console.error('Failed to load workspace folder:', err);
    }
  }

    /* Refresh otomatis kalau ada file baru dari luar Explorer (mis. hasil Save As) */
  useEffect(() => {
    function handleFsChanged() {
      void refreshTree();
    }
    window.addEventListener('ccomp:fs-changed', handleFsChanged);
    return () => window.removeEventListener('ccomp:fs-changed', handleFsChanged);
  }, [workspacePath]);

  /* Buka workspace yang dituju */
  async function handleOpenWorkspace() {
    const selected = await open({ directory: true, multiple: false });
    if (selected && typeof selected === 'string') {
      setWorkspacePath(selected);
      await refreshTree(selected);
    }
  }

  /* Buka Modal (yang tampilan buat create) */
  // Explorer.tsx
function openCreateModal(type: 'file' | 'folder', node?: FileNode) {
  setContextMenu(null);
  setInputName('');

  if (node) {
    // Jika item yang diklik kanan adalah FOLDER, simpan path folder tersebut
    if (node.is_dir) {
      setTargetFolder(node.path);
    } else {
      // Jika item yang diklik kanan adalah FILE, simpan parent folder-nya
      const separator = node.path.includes('\\') ? '\\' : '/';
      const parent = node.path.substring(0, node.path.lastIndexOf(separator));
      setTargetFolder(parent);
    }
  } else {
    // Jika klik di area kosong, buat di root workspace
    setTargetFolder(workspacePath);
  }

  setModalType(type);
}

  /* Buka Modal (yang tampilan buat hapus) */
  function openDeleteConfirm(node: FileNode) {
    setContextMenu(null);
    setNodeToDelete(node);
    setModalType('delete');
  }

  /* Hapus file / folder pake delete_workspace_item */
    async function handleDeleteSubmit() {
    if (!nodeToDelete) return;

    try {
      await invoke('delete_workspace_item', { targetPath: nodeToDelete.path });
      closeTabsForPath(nodeToDelete.path); // tutup tab file yang ikut terhapus
      await refreshTree();
    } catch (err) {
      alert(`Failed to delete item: ${err}`);
    } finally {
      setModalType(null);
      setNodeToDelete(null);
    }
  }

  // Fungsi membuka modal Rename
function openRenameModal(node: FileNode) {
  setContextMenu(null);
  setNodeToRename(node);
  setInputName(node.name); // Isi nama sedia ada sebagai default
  setModalType('rename');
}

// Fungsi mengeksekusi penukaran nama via Tauri
async function handleRenameSubmit() {
  if (!nodeToRename || !inputName.trim() || inputName.trim() === nodeToRename.name) {
    setModalType(null);
    return;
  }

  const separator = nodeToRename.path.includes('\\') ? '\\' : '/';
  const parentPath = nodeToRename.path.substring(0, nodeToRename.path.lastIndexOf(separator));
  const newPath = `${parentPath}${separator}${inputName.trim()}`;

  try {
    await invoke('rename_workspace_item', {
      oldPath: nodeToRename.path,
      newPath: newPath,
    });
    handlePathRenamed(nodeToRename.path, newPath); // update path & nama tab yang terbuka
    await refreshTree();
  } catch (err) {
    alert(`Failed to rename item: ${err}`);
  } finally {
    setModalType(null);
    setNodeToRename(null);
    setInputName('');
  }
}

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const isCtrl = e.ctrlKey || e.metaKey;

      
      /* Shortcut: Ctrl + K untuk mode tunggu (?) */
      if (isCtrl && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        chordActiveRef.current = true;

        if (chordTimeoutRef.current) clearTimeout(chordTimeoutRef.current);
        chordTimeoutRef.current = window.setTimeout(() => {
          chordActiveRef.current = false;
        }, 2000);
        return;
      }

      /* Shortcut: Ctrl + o untuk buka explorer local */
      if (chordActiveRef.current && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        chordActiveRef.current = false;
        if (chordTimeoutRef.current) clearTimeout(chordTimeoutRef.current);
        handleOpenWorkspace();
        return;
      }

      if (!workspacePath || modalType) return;

      /* Shortcut: Ctrl + Shift + N untuk New Folder */
      if (isCtrl && e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        openCreateModal('folder');
        return;
      }

      /* Shortcut: Ctrl + N utnuk New File */
      if (isCtrl && !e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        openCreateModal('file');
        return;
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      if (chordTimeoutRef.current) clearTimeout(chordTimeoutRef.current);
    };
  }, [workspacePath, modalType]);


  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setContextMenu(null);
      }
    }

    function handleScroll() {
      setContextMenu(null);
    }

    if (contextMenu) {
      window.addEventListener('mousedown', handleClickOutside);
      window.addEventListener('scroll', handleScroll, true);
    }

    return () => {
      window.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, [contextMenu]);

  
  /* Handle Submit Modal Create file / folder  */
  // Explorer.tsx
async function handleModalSubmit() {
  // PENTING: Gunakan targetFolder, jika kosong baru pakai workspacePath
  const baseDir = targetFolder || workspacePath;
  if (!inputName.trim() || !baseDir) return;

  const trimmed = inputName.trim();
  try {
    let createdFilePath: string | null = null;

    if (modalType === 'file') {
      await invoke('create_workspace_file', {
        baseDir: baseDir, // 👈 Kirim path folder target ke Rust
        relativePath: trimmed,
      });

      // Susun path file baru sendiri (bukan dari hasil Rust, karena di Windows
      // hasilnya berawalan \\?\ sehingga tidak cocok dengan path di Explorer)
      const sep = baseDir.includes('\\') ? '\\' : '/';
      createdFilePath = `${baseDir.replace(/[/\\]+$/, '')}${sep}${trimmed.replace(/[/\\]+/g, sep)}`;
    } else if (modalType === 'folder') {
      await invoke('create_workspace_folder', {
        baseDir: baseDir,
        relativePath: trimmed,
      });
    }
    await refreshTree();

    // File baru langsung dibuka di editor dan kursor siap mengetik
    if (createdFilePath) {
      requestEditorFocus(createdFilePath);
      onSelectFile?.(createdFilePath);
    }
  } catch (err) {
    alert(`Failed to create ${modalType}: ${err}`);
  } finally {
    setModalType(null);
    setInputName('');
    setTargetFolder(''); // Reset setelah selesai
  }
}

  /* Untuk handle click kanan (dia itung koordinat x dan y) */
  const handleContextMenu = (e: React.MouseEvent, node?: FileNode) => {
    if (!workspacePath) return;

    e.preventDefault();
    e.stopPropagation();

    const menuWidth = 190;
    const menuHeight = node ? 140 : 110;
    let x = e.clientX;
    let y = e.clientY;

    if (x + menuWidth > window.innerWidth) x = window.innerWidth - menuWidth - 4;
    if (y + menuHeight > window.innerHeight) y = window.innerHeight - menuHeight - 4;

    setContextMenu({ x, y, node });
  };

  const rootName = workspacePath.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || workspacePath;

  // ga sempet gimana cek, maapkeun
  return (
    <div className={styles.explorerContainer}>
      {/* Header bar Explorer & Action Buttons */}
      {/* <div className={styles.headerBar}>
        <span className={styles.headerTitle}>Explorer</span>
        {workspacePath && (
          <div className={styles.actionGroup}>
            <button
              onClick={() => openCreateModal('file')}
              title="New File (Ctrl+N)"
              className={styles.actionButton}
            >
              <VscNewFile size={15} />
            </button>
            <button
              onClick={() => openCreateModal('folder')}
              title="New Folder (Ctrl+Shift+N)"
              className={styles.actionButton}
            >
              <VscNewFolder size={15} />
            </button>
          </div>
        )}
      </div> */}

      {/* Header bar Explorer & Action Buttons */}
      <div className={styles.headerBar}>
        <span className={styles.headerTitle}>Explorer</span>
        {workspacePath && (
          <div className={styles.actionGroup}>
            {/* 1. Tombol Buka / Ganti Folder (Open Workspace) */}
            <button
              onClick={handleOpenWorkspace}
              title="Open Folder (Ctrl+K, O)"
              className={styles.actionButton}
            >
              <VscFolderOpened size={15} />
            </button>

            {/* 2. Tombol New File */}
            <button
              onClick={() => openCreateModal('file')}
              title="New File (Ctrl+N)"
              className={styles.actionButton}
            >
              <VscNewFile size={15} />
            </button>

            {/* 3. Tombol New Folder */}
            <button
              onClick={() => openCreateModal('folder')}
              title="New Folder (Ctrl+Shift+N)"
              className={styles.actionButton}
            >
              <VscNewFolder size={15} />
            </button>
          </div>
        )}
      </div>

      {/* State 1: Jika belum ada folder yang dibuka */}
      {fileTree.length === 0 && !workspacePath ? (
        <div className={styles.emptyState}>
          <p className={styles.emptyText}>No folder opened</p>
          <button onClick={handleOpenWorkspace} className={styles.openFolderButton}>
            Open Folder
          </button>
        </div>
      ) : (
        /* State 2: Saat folder sudah aktif (GANTI BAGIAN DIV INI) */
        <div 
          onContextMenu={(e) => {
            // Hanya tangkap klik kanan jika diklik di area kosong explorer
            if (e.target === e.currentTarget) {
              handleContextMenu(e);
            }
          }} 
          className={styles.treeContainer}
        >
          <div className={styles.rootName}>{rootName}</div>
          <div className={styles.treeList}>
            {fileTree.map((node) => (
              <FileItem
                key={node.path}
                node={node}
                onSelectFile={onSelectFile}
                onRefresh={() => refreshTree()}
                onContextMenu={handleContextMenu} // Pass fungsi ini ke FileItem
              />
            ))}
          </div>
        </div>
      )}

      {/* CUSTOM CONTEXT MENU */}
      {contextMenu && (
        <div
          ref={menuRef}
          className={styles.contextMenu}
          style={{ top: `${contextMenu.y}px`, left: `${contextMenu.x}px` }}
        >
          <ContextMenuItem
            label="New File..."
            shortcut="Ctrl+N"
            onClick={() => openCreateModal('file', contextMenu.node)} 
          />
          <ContextMenuItem
            label="New Folder..."
            shortcut="Ctrl+Shift+N"
            onClick={() => openCreateModal('folder', contextMenu.node)} 
          />

          {contextMenu.node && (
            <>
              <div className={styles.menuDivider} />
              <ContextMenuItem
                label="Rename..."
                onClick={() => openRenameModal(contextMenu.node!)}
              />
              <ContextMenuItem
                label="Delete"
                shortcut="Delete"
                icon={<VscTrash size={13} style={{ color: '#f87171' }} />}
                onClick={() => openDeleteConfirm(contextMenu.node!)}
              />
            </>
          )}

          <div className={styles.menuDivider} />
          <ContextMenuItem
            label="Refresh Explorer"
            icon={<VscRefresh size={13} />}
            onClick={() => {
              setContextMenu(null);
              refreshTree();
            }}
          />
        </div>
      )}

      {/* CUSTOM DIALOG: CREATE / RENAME */}
      {(modalType === 'file' || modalType === 'folder' || modalType === 'rename') && (
        <div className={styles.modalOverlay} onClick={() => setModalType(null)}>
          <div className={styles.modalBox} onClick={(e) => e.stopPropagation()}>
            <div className={styles.modalTitle}>
              {modalType === 'rename'
                ? `Rename '${nodeToRename?.name}'`
                : `Create New ${modalType === 'file' ? 'File' : 'Folder'}`}
            </div>
            <input
              ref={modalInputRef}
              type="text"
              placeholder={modalType === 'file' ? 'e.g., index.ts' : 'e.g., components'}
              value={inputName}
              onChange={(e) => setInputName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  modalType === 'rename' ? handleRenameSubmit() : handleModalSubmit();
                }
                if (e.key === 'Escape') setModalType(null);
              }}
              className={styles.modalInput}
            />
            <div className={styles.modalActions}>
              <button onClick={() => setModalType(null)} className={`${styles.btnBase} ${styles.btnCancel}`}>
                Cancel
              </button>
              <button
                onClick={modalType === 'rename' ? handleRenameSubmit : handleModalSubmit}
                className={`${styles.btnBase} ${styles.btnConfirm}`}
              >
                {modalType === 'rename' ? 'Rename' : 'Create'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CUSTOM DIALOG: KONFIRMASI DELETE */}
      {modalType === 'delete' && nodeToDelete && (
        <div className={styles.modalOverlay} onClick={() => setModalType(null)}>
          <div className={styles.modalBox} onClick={(e) => e.stopPropagation()}>
            <div className={styles.modalTitle}>Confirm Delete</div>
            <p className={styles.modalDescription}>
              Are you sure you want to delete <strong className={styles.highlightText}>'{nodeToDelete.name}'</strong>?
              {nodeToDelete.is_dir && ' This will also delete all files inside it.'}
            </p>
            <div className={styles.modalActions}>
              <button onClick={() => setModalType(null)} className={`${styles.btnBase} ${styles.btnCancel}`}>
                Cancel
              </button>
              <button onClick={handleDeleteSubmit} className={`${styles.btnBase} ${styles.btnDelete}`}>
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Sub-komponen Item Context Menu (Bebas dari State & Hover JS)
function ContextMenuItem({
  label,
  shortcut,
  onClick,
  icon,
}: {
  label: string;
  shortcut?: string;
  onClick: () => void;
  icon?: React.ReactNode;
}) {
  return (
    <div onClick={onClick} className={styles.menuItem}>
      <span>{label}</span>
      {shortcut && <span className={styles.shortcut}>{shortcut}</span>}
      {icon && <span className={styles.menuIcon}>{icon}</span>}
    </div>
  );
}