import * as vscode from 'vscode';
import * as path from 'path';
import AdmZip from 'adm-zip';
import { PTXNode, PTXTreeProvider } from './treeProvider';

// ─── Read-only virtual filesystem ────────────────────────────────────────────

class PtxViewFileSystem implements vscode.FileSystemProvider {
    private readonly _onDidChangeFile = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
    readonly onDidChangeFile: vscode.Event<vscode.FileChangeEvent[]> = this._onDidChangeFile.event;
    private readonly _files = new Map<string, Uint8Array>();

    set(uri: vscode.Uri, content: string): void {
        this._files.set(uri.toString(), Buffer.from(content, 'utf-8'));
        this._onDidChangeFile.fire([{ type: vscode.FileChangeType.Changed, uri }]);
    }

    has(uri: vscode.Uri): boolean { return this._files.has(uri.toString()); }

    stat(uri: vscode.Uri): vscode.FileStat {
        const data = this._files.get(uri.toString());
        if (!data) { throw vscode.FileSystemError.FileNotFound(uri); }
        return { type: vscode.FileType.File, ctime: 0, mtime: 0, size: data.length };
    }

    readFile(uri: vscode.Uri): Uint8Array {
        const data = this._files.get(uri.toString());
        if (!data) { throw vscode.FileSystemError.FileNotFound(uri); }
        return data;
    }

    readDirectory(_uri: vscode.Uri): [string, vscode.FileType][] { return []; }
    createDirectory(_uri: vscode.Uri): void { throw vscode.FileSystemError.NoPermissions(_uri); }
    writeFile(_uri: vscode.Uri, _c: Uint8Array): void { throw vscode.FileSystemError.NoPermissions(_uri); }
    delete(_uri: vscode.Uri): void { throw vscode.FileSystemError.NoPermissions(_uri); }
    rename(_s: vscode.Uri, _d: vscode.Uri): void { throw vscode.FileSystemError.NoPermissions(_s); }
    watch(_uri: vscode.Uri): vscode.Disposable { return new vscode.Disposable(() => { }); }
}

// ─── Custom editor (auto-trigger on .ptx click) ───────────────────────────────

class PtxEditorProvider implements vscode.CustomReadonlyEditorProvider<vscode.CustomDocument> {
    static readonly viewType = 'ptx-preview.ptx';

    constructor(
        private readonly fs: PtxViewFileSystem,
        private readonly tree: PTXTreeProvider
    ) { }

    async openCustomDocument(uri: vscode.Uri): Promise<vscode.CustomDocument> {
        return { uri, dispose: () => { } };
    }

    async resolveCustomEditor(
        document: vscode.CustomDocument,
        webviewPanel: vscode.WebviewPanel,
        _token: vscode.CancellationToken
    ): Promise<void> {
        webviewPanel.webview.html = `<!DOCTYPE html><html><body
            style="font-family:var(--vscode-font-family);padding:16px;">Loading…</body></html>`;

        const ptxPath = document.uri.fsPath;
        try {
            await loadPtx(ptxPath, this.fs, this.tree);
        } catch (err) {
            webviewPanel.webview.html =
                `<!DOCTYPE html><html><body style="color:red;padding:16px;">Error: ${err}</body></html>`;
            return;
        }

        // Close the .ptx tab — only needed to trigger the extension
        setTimeout(async () => {
            for (const group of vscode.window.tabGroups.all) {
                for (const tab of group.tabs) {
                    if (tab.input instanceof vscode.TabInputCustom &&
                        tab.input.uri.fsPath === ptxPath) {
                        await vscode.window.tabGroups.close(tab, true);
                    }
                }
            }
        }, 400);
    }
}

// ─── Virtual directory tree (intermediate representation) ─────────────────────
// We build this from the flat zip entry list before producing PTXNodes,
// so we can faithfully reconstruct the directory hierarchy.

interface VDir {
    dirs: Map<string, VDir>;              // subdirectory name → subtree
    files: Map<string, AdmZip.IZipEntry>; // filename → zip entry
}

function newVDir(): VDir {
    return { dirs: new Map(), files: new Map() };
}

/** Insert a zip entry into the virtual directory tree. */
function insertEntry(root: VDir, entry: AdmZip.IZipEntry): void {
    if (entry.isDirectory) { return; }

    const parts = entry.entryName.replace(/\\/g, '/').split('/');
    let cur = root;
    for (let i = 0; i < parts.length - 1; i++) {
        const seg = parts[i];
        if (!cur.dirs.has(seg)) { cur.dirs.set(seg, newVDir()); }
        cur = cur.dirs.get(seg)!;
    }
    cur.files.set(parts[parts.length - 1], entry);
}

// ─── Recursive extraction ─────────────────────────────────────────────────────

interface ExtractionResult {
    nodes: PTXNode[];
    otxCount: number;
    hasEmbeddedPtx: boolean;
    firstOtx?: PTXNode;
}

/**
 * Walk a VDir and produce PTXNodes + populate the virtual FS.
 *
 * @param vdir          Current virtual directory node
 * @param ptxRoot       Absolute path of the outermost .ptx on disk (used for URI scheme)
 * @param virtualPrefix Path prefix built during recursion (e.g. "subdir/inner.ptx/")
 * @param fs            Virtual FS to populate with file content
 */
function walkVDir(
    vdir: VDir,
    ptxRoot: string,
    virtualPrefix: string,
    fs: PtxViewFileSystem
): ExtractionResult {
    const nodes: PTXNode[] = [];
    let otxCount = 0;
    let hasEmbeddedPtx = false;
    let firstOtx: PTXNode | undefined;

    // ── Files at this level ─────────────────────────────────────────────────
    for (const [filename, entry] of vdir.files) {
        // Skip binary map files — no parser available
        if (filename.endsWith('.map')) { continue; }

        if (filename.endsWith('.ptx')) {
            // ── Embedded PTX: unzip from buffer and recurse ────────────────
            hasEmbeddedPtx = true;
            const embeddedRoot = newVDir();
            const embeddedZip = new AdmZip(entry.getData());
            for (const e of embeddedZip.getEntries()) { insertEntry(embeddedRoot, e); }

            const child = walkVDir(embeddedRoot, ptxRoot, virtualPrefix + filename + '/', fs);

            nodes.push({ label: filename, type: 'ptx-embedded', children: child.nodes });

            otxCount += child.otxCount;
            if (child.hasEmbeddedPtx) { hasEmbeddedPtx = true; }
            if (!firstOtx && child.firstOtx) { firstOtx = child.firstOtx; }

        } else if (filename.endsWith('.otx') || filename === 'index.xml') {
            // ── Displayable text file ──────────────────────────────────────
            const uri = vscode.Uri.from({
                scheme: 'ptxview',
                path: ptxRoot + '/' + virtualPrefix + filename
            });
            fs.set(uri, entry.getData().toString('utf-8'));

            const node: PTXNode = { label: filename, type: 'ptx-file', children: [], uri };
            nodes.push(node);

            if (filename.endsWith('.otx')) {
                otxCount++;
                if (!firstOtx) { firstOtx = node; }
            }
        }
        // All other extensions are silently ignored
    }

    // ── Subdirectories ──────────────────────────────────────────────────────
    for (const [dirname, subVDir] of vdir.dirs) {
        const child = walkVDir(subVDir, ptxRoot, virtualPrefix + dirname + '/', fs);

        // Only add the directory node if it contains something we care about
        if (child.nodes.length > 0) {
            nodes.push({ label: dirname, type: 'dir', children: child.nodes });

            otxCount += child.otxCount;
            if (child.hasEmbeddedPtx) { hasEmbeddedPtx = true; }
            if (!firstOtx && child.firstOtx) { firstOtx = child.firstOtx; }
        }
    }

    return { nodes, otxCount, hasEmbeddedPtx, firstOtx };
}

// ─── Load & display ───────────────────────────────────────────────────────────

async function loadPtx(
    ptxPath: string,
    fs: PtxViewFileSystem,
    tree: PTXTreeProvider
): Promise<void> {
    const root = newVDir();
    const zip = new AdmZip(ptxPath);
    for (const entry of zip.getEntries()) { insertEntry(root, entry); }

    const { nodes, otxCount, hasEmbeddedPtx, firstOtx } = walkVDir(root, ptxPath, '', fs);

    const setting = vscode.workspace.getConfiguration('ptxPreview').get<string>('mode', 'direct');

    // Force panel mode when the archive is non-trivial
    const usePanel = setting === 'panel' || otxCount > 1 || hasEmbeddedPtx;

    if (usePanel) {
        tree.load(path.basename(ptxPath), nodes);
        await vscode.commands.executeCommand('setContext', 'ptxPreview.hasPtx', true);
        await vscode.commands.executeCommand('workbench.view.extension.ptx-preview-container');
    }

    // Always open the first OTX in the editor
    if (firstOtx?.uri) {
        await openFileUri(firstOtx.uri, firstOtx.label);
    }
}

// ─── Open helper ─────────────────────────────────────────────────────────────

async function openFileUri(uri: vscode.Uri, label: string): Promise<void> {
    const doc = await vscode.workspace.openTextDocument(uri);
    const ext = path.extname(label).toLowerCase();
    if (ext === '.otx' || ext === '.xml') {
        try { await vscode.languages.setTextDocumentLanguage(doc, 'xml'); } catch { /* ignore */ }
    }
    await vscode.window.showTextDocument(doc, { preview: false, preserveFocus: false });
}

// ─── Activate ────────────────────────────────────────────────────────────────

export function activate(context: vscode.ExtensionContext): void {
    const fs = new PtxViewFileSystem();
    const tree = new PTXTreeProvider();

    context.subscriptions.push(
        vscode.workspace.registerFileSystemProvider('ptxview', fs, {
            isReadonly: true,
            isCaseSensitive: true
        })
    );

    const treeView = vscode.window.createTreeView('ptxPreviewView', {
        treeDataProvider: tree,
        showCollapseAll: true
    });
    context.subscriptions.push(treeView);

    context.subscriptions.push(
        vscode.window.registerCustomEditorProvider(
            PtxEditorProvider.viewType,
            new PtxEditorProvider(fs, tree),
            { supportsMultipleEditorsPerDocument: false }
        )
    );

    // Called by tree item click
    context.subscriptions.push(
        vscode.commands.registerCommand(
            'ptxPreview.openFile',
            async (uri: vscode.Uri, label: string) => {
                await openFileUri(uri, label);
            }
        )
    );

    // Right-click context menu on .ptx files in the explorer
    context.subscriptions.push(
        vscode.commands.registerCommand(
            'ptxPreview.showPTXTree',
            async (uri: vscode.Uri) => {
                try {
                    await loadPtx(uri.fsPath, fs, tree);
                } catch (err) {
                    vscode.window.showErrorMessage(`PTX error: ${err}`);
                }
            }
        )
    );
}

export function deactivate(): void { }
