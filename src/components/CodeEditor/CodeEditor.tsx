import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  Layout,
  TabNode,
  TabSetNode,
  BorderNode,
  Actions,
  Action,
  Model,
  ITabRenderValues,
  ITabSetRenderValues,
} from 'flexlayout-react';
import Editor from '@monaco-editor/react';
import { flexlayoutModel } from './model';
import { FileIcon } from '../SidebarLeft/FileIcon';
import { isDirty, useTabStore } from './useTabStore';
import { confirmCloseDirtyTab, consumeEditorFocusRequest, saveFile } from './fileActions';
import { schedulePersist } from './session';
import styles from './CodeEditor.module.css';
import { invoke } from '@tauri-apps/api/core';
import { analyzeActiveFile, reapplyAnalysisRules } from './analysisActions';
import { AppSettings, DEFAULT_SETTINGS } from '../../features/Settings/settingsTypes';
import { loadAppSettings } from '../../features/Settings/useSettingsStore';
import { resolveResource } from '@tauri-apps/api/path';

const GCC_PATH = 'toolchains/windows-x86_64/mingw64/bin/gcc.exe';
const GPP_PATH = 'toolchains/windows-x86_64/mingw64/bin/g++.exe';

type EditorFontSettings = Pick<AppSettings['general'], 'fontFamily' | 'fontSize'>;

const EditorFontContext = createContext<EditorFontSettings>({
  fontFamily: DEFAULT_SETTINGS.general.fontFamily,
  fontSize: DEFAULT_SETTINGS.general.fontSize,
});

function formatEditorFontFamily(fontFamily: string): string {
  const clean = fontFamily.trim().replace(/['"]/g, '');
  if (!clean || clean.toLowerCase() === 'consolas') {
    return "Consolas, 'Courier New', monospace";
  }
  return `'${clean}', Consolas, 'Courier New', monospace`;
}

function remeasureEditorFonts(
  monaco: any,
  fontFamily: string,
  fontSize: number
): void {
  monaco.editor.remeasureFonts();

  const clean = fontFamily.trim().replace(/['"]/g, '');
  if (!document.fonts || !clean) return;

  document.fonts
    .load(`${fontSize}px "${clean}"`)
    .then(() => monaco.editor.remeasureFonts())
    .catch(() => {});
}

function EditorTab({ fileId }: { fileId: string }) {
  const file = useTabStore((s) => s.openFiles.get(fileId));
  const updateContent = useTabStore((s) => s.updateContent);
  const editorFont = useContext(EditorFontContext);

  const editorRef = useRef<any>(null);
  const monacoRef = useRef<any>(null);
  const decorationIdsRef = useRef<string[]>([]);

  useEffect(() => {
    if (!monacoRef.current) return;
    remeasureEditorFonts(monacoRef.current, editorFont.fontFamily, editorFont.fontSize);
  }, [editorFont.fontFamily, editorFont.fontSize]);

  useEffect(() => {
    if (!file) return;

    const applyHighlight = (path: string, line: number, word: string) => {
      if (!file.path) return;

      const normalizedEventPath = path.replace(/\\/g, '/').toLowerCase();
      const normalizedFilePath = file.path.replace(/\\/g, '/').toLowerCase();

      if (normalizedEventPath !== normalizedFilePath || !editorRef.current || !monacoRef.current) return;
      
      const editor = editorRef.current;
      const monaco = monacoRef.current;

      editor.revealLineInCenter(line);

      const model = editor.getModel();
      if (model) {
        const text = model.getLineContent(line);
        const col = text.toLowerCase().indexOf(word.toLowerCase()) + 1;
        
        if (col > 0) {
          decorationIdsRef.current = editor.deltaDecorations(decorationIdsRef.current, [
            {
              range: new monaco.Range(line, col, line, col + word.length),
              options: { inlineClassName: 'vscode-search-highlight-editor' }
            }
          ]);
        } else {
          editor.setPosition({ lineNumber: line, column: 1 });
        }
      }
      editor.focus();
    };

    const handleSearchEvent = (e: Event) => {
      const customEvent = e as CustomEvent;
      const { path, line, word } = customEvent.detail;
      
      setTimeout(() => {
        applyHighlight(path, line, word);
      }, 50);
    };

    window.addEventListener('ccomp:search-goto', handleSearchEvent);
    return () => window.removeEventListener('ccomp:search-goto', handleSearchEvent);
  }, [file?.path]);

  if (!file) {
    return <div style={{ color: '#aaa', padding: 16 }}>Loading file...</div>;
  }

  // If there is error (such as when the file is not UTF-8)
  if (file.error) {
      return (
          <div className={styles.errorContainer}>
              <h3>Unable to display file</h3>
              <p>{file.error}</p>
          </div>
      );
  }

  return (
    <Editor
      height="100%"
      theme="ccomp-dark" 
      path={file.id} 
      language={file.language}
      value={file.content}
      onChange={(value) => {
      const content = value ?? '';

      console.log('[EDITOR] Content changed:', {
        id: file.id,
        title: file.title,
        contentLength: content.length,
      });

      updateContent(file.id, content);

      const storedFile = useTabStore
        .getState()
        .openFiles.get(file.id);

      console.log('[STORE] After updateContent:', {
        id: file.id,
        contentLength: storedFile?.content.length,
      });
    }}
      onMount={(editor, monaco) => {
        editorRef.current = editor;
        monacoRef.current = monaco;
        remeasureEditorFonts(monaco, editorFont.fontFamily, editorFont.fontSize);

        if (file.path && consumeEditorFocusRequest(file.path)) editor.focus();

        const pending = (window as any).__pendingSearchJump;
        
        if (
          pending && 
          file.path && 
          pending.path.replace(/\\/g, '/').toLowerCase() === file.path.replace(/\\/g, '/').toLowerCase()
        ) {
          setTimeout(() => {
            editor.revealLineInCenter(pending.line);
            const model = editor.getModel();
            if (model) {
              const text = model.getLineContent(pending.line);
              const col = text.toLowerCase().indexOf(pending.word.toLowerCase()) + 1;
              if (col > 0) {
                decorationIdsRef.current = editor.deltaDecorations(decorationIdsRef.current, [
                  {
                    range: new monaco.Range(pending.line, col, pending.line, col + pending.word.length),
                    options: { inlineClassName: 'vscode-search-highlight-editor' }
                  }
                ]);
                editor.setPosition({ lineNumber: pending.line, column: col });
              } else {
                editor.setPosition({ lineNumber: pending.line, column: 1 });
              }
            }
            editor.focus();
            ;(window as any).__pendingSearchJump = null;
          }, 50);
        }

        editor.onDidChangeCursorPosition((e: any) => {
          if (
            decorationIdsRef.current.length > 0 && 
            e.reason === monaco.editor.CursorChangeReason.Explicit
          ) {
            decorationIdsRef.current = editor.deltaDecorations(decorationIdsRef.current, []);
          }
        });

        // Ctrl+S saat kursor berada di dalam editor
        // Ambil ID aktif saat shortcut ditekan, bukan ID file yang tertangkap saat onMount.
        editor.addCommand(
          monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS,
          () => {
            const state = useTabStore.getState();
            const id = state.activeFileId;

            if (!id) return;

            const activeFile = state.openFiles.get(id);
            if (!activeFile) return;
            void saveFile(id);
          },
        );
      }}
      options={{
        fontSize: editorFont.fontSize,
        fontFamily: formatEditorFontFamily(editorFont.fontFamily),
        automaticLayout: true,
        scrollBeyondLastLine: false,
        tabSize: 2,
        minimap: { enabled: true },
      }}
    />
  );
}

function TabLabel({
  fileId,
  fallback,
}: {
  fileId: string;
  fallback: string;
}) {
  const file = useTabStore((s) => s.openFiles.get(fileId));

  const dirty = file ? isDirty(file) : false;
  const title = file?.title ?? fallback;

  const fileName = file?.path
    ? file.path.split(/[\\/]/).pop() || title
    : title;

  return (
    <span
      className={styles.tabLabelWrap}
      title={file?.path ?? title}
    >
      <span className={styles.tabIcon}>
        <FileIcon fileName={fileName} isDir={false} />
      </span>
      <span className={styles.tabLabel}>
        {title}
      </span>
      {dirty && <span className={styles.dirtyDot} />}
    </span>
  );
}

export default function CodeEditor() {
  const openFiles = useTabStore((s) => s.openFiles);

  const [autoSaveConfig, setAutoSaveConfig] = useState<{
    autoSave: boolean;
    autoSaveDelayMs: number;
  }>({
    autoSave: DEFAULT_SETTINGS.general.autoSave,
    autoSaveDelayMs: DEFAULT_SETTINGS.general.autoSaveDelayMs,
  });

  const [editorFont, setEditorFont] = useState<EditorFontSettings>({
    fontFamily: DEFAULT_SETTINGS.general.fontFamily,
    fontSize: DEFAULT_SETTINGS.general.fontSize,
  });

  useEffect(() => {
    let mounted = true;

    loadAppSettings().then((settings) => {
      if (!mounted) return;
      setAutoSaveConfig({
        autoSave: settings.general.autoSave,
        autoSaveDelayMs: settings.general.autoSaveDelayMs,
      });
      setEditorFont({
        fontFamily: settings.general.fontFamily,
        fontSize: settings.general.fontSize,
      });
    });

    const handleSettingsUpdated = (e: Event) => {
      const updated = (e as CustomEvent<AppSettings>).detail;
      if (!updated) return;

      setAutoSaveConfig({
        autoSave: updated.general.autoSave,
        autoSaveDelayMs: updated.general.autoSaveDelayMs,
      });
      setEditorFont({
        fontFamily: updated.general.fontFamily,
        fontSize: updated.general.fontSize,
      });

      void reapplyAnalysisRules(updated);
    };

    window.addEventListener('onSettingsUpdated', handleSettingsUpdated);
    return () => {
      mounted = false;
      window.removeEventListener('onSettingsUpdated', handleSettingsUpdated);
    };
  }, []);

  // Auto Save
  useEffect(() => {
    if (!autoSaveConfig.autoSave) return;

    const dirtyFiles = Array.from(openFiles.values()).filter(
      (file) => Boolean(file.path) && !file.error && isDirty(file)
    );

    if (dirtyFiles.length === 0) return;

    const timer = window.setTimeout(() => {
      const latestOpenFiles = useTabStore.getState().openFiles;

      for (const candidate of dirtyFiles) {
        const current = latestOpenFiles.get(candidate.id);
        if (current && current.path && !current.error && isDirty(current)) {
          void saveFile(current.id);
        }
      }
    }, autoSaveConfig.autoSaveDelayMs);

    return () => window.clearTimeout(timer);
  }, [openFiles, autoSaveConfig.autoSave, autoSaveConfig.autoSaveDelayMs]);

  useEffect(() => {
    if (!document.getElementById('ccomp-search-highlight-style')) {
      const style = document.createElement('style');
      style.id = 'ccomp-search-highlight-style';
      style.innerHTML = `
        .vscode-search-highlight-editor {
          background-color: rgba(228, 127, 44, 0.4) !important;
          border-radius: 2px !important;
        }
      `;
      document.head.appendChild(style);
    }
  }, []);

  const factory = useCallback((node: TabNode) => {
    if (node.getComponent() === 'editor') {
      return <EditorTab fileId={node.getId()} />;
    }
    return null;
  }, []);

  const handleRenderTab = useCallback((node: TabNode, values: ITabRenderValues) => {
    values.content = <TabLabel fileId={node.getId()} fallback={node.getName()} />;
  }, []);

  const handleRenderTabSet = useCallback((
  node: TabSetNode | BorderNode,
  renderValues: ITabSetRenderValues
  ) => {
    console.log('TABSET CALLBACK FIRED', node.getId())

    renderValues.buttons.push(
      <button
        key="analyze"
        className={styles.runButton}
        onClick={handleAnalyze}
      >
        Analyze
      </button>,
      <button
        key="run"
        className={styles.runButton}
        onClick={handleRun}
      >
        Run
      </button>
    );
  }, []);

  const handleAction = useCallback((action: Action) => {
    if (action.type === Actions.DELETE_TAB) {
      const id = action.data.node as string;
      const file = useTabStore.getState().openFiles.get(id);

      if (file && isDirty(file)) {
        void confirmCloseDirtyTab(id);
        return undefined;
      }
      useTabStore.getState().closeFile(id);
    }
    return action;
  }, []);

  const handleModelChange = useCallback((model: Model) => {
    const selected = model.getActiveTabset()?.getSelectedNode();
    if (selected) useTabStore.getState().setActiveFileId(selected.getId());
    schedulePersist();
  }, []);

  const handleRun = async () => {
    const { activeFileId, openFiles } = useTabStore.getState();

    if (!activeFileId) {
      console.log('No active file.');
      return;
    }

    const file = openFiles.get(activeFileId);

    if (!file) {
      console.log('Active file not found.');
      return;
    }

    // Kalo misal ada error, isi filenya kosongan, jadi jangan ada logic run
    if (file.error) {
      console.warn('Running file with error is not allowed.');
      return;
    }

    if (!file.path) {
      console.log('Please save the file before running.');
      return;
    }

    try {
      const extension = file.path.split('.').pop()?.toLowerCase();

      let compilerResource: string;

      switch (extension) {
        case 'c':
          compilerResource = GCC_PATH;
          break;

        case 'cpp':
          compilerResource = GPP_PATH;
          break;

        default:
          throw new Error('Unsupported source file extension.');
      }

      const compilerPath = await resolveResource(compilerResource);

      console.log('Used compiler path:', compilerPath);

      const result = await invoke<string>('run_code', {
        filePath: file.path,
        compilerPath: compilerPath,
      });

      console.log(result);
    } catch (error) {
      console.error('Failed to run code:', error);
    }
  };

  const handleAnalyze = async () => {
    await analyzeActiveFile();
  };

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        const id = useTabStore.getState().activeFileId;

        console.log('[SAVE SOURCE] Window:', {
          activeFileId: id,
          title: id
            ? useTabStore.getState().openFiles.get(id)?.title
            : null,
        });

        if (id) {
          void saveFile(id);
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  return (
    <div
      className={styles['code-editor']}
      style={{ height: '100%', width: '100%', position: 'relative' }}
    >
      <div className={styles['menu-top']}>
      </div>

      <div
        className={styles['menu-tabs']}
        style={{ position: 'relative', width: '100%', height: '100%', minHeight: 0 }}
      >
        <div style={{ position: 'absolute', inset: 0 }}>
          <EditorFontContext.Provider value={editorFont}>
            <Layout
              model={flexlayoutModel}
              factory={factory}
              onRenderTab={handleRenderTab}
              onRenderTabSet={handleRenderTabSet}
              onAction={handleAction}
              onModelChange={handleModelChange}
            />
          </EditorFontContext.Provider>
        </div>
      </div>
    </div>
  );
}