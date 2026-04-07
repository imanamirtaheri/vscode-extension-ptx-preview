import * as vscode from 'vscode';
import * as path from 'path';

// ─── Node model ──────────────────────────────────────────────────────────────

export interface PTXNode {
    label: string;
    /** ptx-archive = top-level root | ptx-embedded = nested .ptx | dir = plain folder | ptx-file = leaf */
    type: 'ptx-archive' | 'ptx-embedded' | 'dir' | 'ptx-file';
    children: PTXNode[];
    uri?: vscode.Uri;   // set for openable files
}

// ─── Tree item ───────────────────────────────────────────────────────────────

export class PTXTreeItem extends vscode.TreeItem {
    constructor(public readonly ptxNode: PTXNode) {
        const collapsible = ptxNode.children.length > 0
            ? vscode.TreeItemCollapsibleState.Expanded
            : vscode.TreeItemCollapsibleState.None;

        super(ptxNode.label, collapsible);

        switch (ptxNode.type) {
            case 'ptx-archive':
                this.iconPath = new vscode.ThemeIcon('archive');
                this.tooltip = 'PTX archive';
                this.contextValue = 'ptxArchive';
                break;

            case 'ptx-embedded':
                this.iconPath = new vscode.ThemeIcon('archive');
                this.tooltip = 'Embedded PTX archive';
                this.contextValue = 'ptxEmbedded';
                break;

            case 'dir':
                this.iconPath = new vscode.ThemeIcon('folder');
                this.contextValue = 'ptxDir';
                break;

            case 'ptx-file': {
                const ext = path.extname(ptxNode.label).toLowerCase();
                this.iconPath = new vscode.ThemeIcon(ext === '.otx' || ext === '.xml' ? 'file-code' : 'file');
                this.contextValue = 'ptxFile';
                if (ptxNode.uri) {
                    this.command = {
                        command: 'ptxPreview.openFile',
                        title: 'Open',
                        arguments: [ptxNode.uri, ptxNode.label]
                    };
                }
                break;
            }
        }
    }
}

// ─── Tree provider ───────────────────────────────────────────────────────────

export class PTXTreeProvider implements vscode.TreeDataProvider<PTXTreeItem> {
    private readonly _onDidChangeTreeData = new vscode.EventEmitter<void>();
    readonly onDidChangeTreeData: vscode.Event<void> = this._onDidChangeTreeData.event;

    private _rootLabel = '';
    private _nodes: PTXNode[] = [];

    load(rootLabel: string, nodes: PTXNode[]): void {
        this._rootLabel = rootLabel;
        this._nodes = nodes;
        this._onDidChangeTreeData.fire();
    }

    getTreeItem(element: PTXTreeItem): vscode.TreeItem { return element; }

    getChildren(element?: PTXTreeItem): PTXTreeItem[] {
        if (!this._rootLabel) { return []; }

        if (!element) {
            const root: PTXNode = { label: this._rootLabel, type: 'ptx-archive', children: this._nodes };
            return [new PTXTreeItem(root)];
        }

        return element.ptxNode.children.map(n => new PTXTreeItem(n));
    }
}
