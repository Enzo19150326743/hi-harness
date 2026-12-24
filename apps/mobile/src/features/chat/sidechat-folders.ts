import type { SidechatFolder, SidechatSummary } from '@hi-harness/contracts';
import type { Project } from './sidechats';

export function folderPaths(folders: readonly SidechatFolder[]) {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const paths = new Map<string, SidechatFolder[]>();
  for (const folder of folders) {
    let next: SidechatFolder | undefined = folder;
    const seen = new Set<string>();
    const path: SidechatFolder[] = [];
    while (next && !seen.has(next.id)) {
      seen.add(next.id);
      path.push(next);
      next = next.parentId ? byId.get(next.parentId) : undefined;
    }
    // A missing parent or an invalid cycle must not hide the thread.
    paths.set(folder.id, next ? [folder] : path.reverse());
  }
  return paths;
}
export type FolderPaths = ReturnType<typeof folderPaths>;
export function folderLabel(paths: FolderPaths, id: string | null) {
  return id
    ? paths
        .get(id)
        ?.map((f) => f.name)
        .join(' / ')
    : undefined;
}
export function matchesProject(
  item: SidechatSummary,
  project: Project | undefined,
  paths: FolderPaths,
) {
  if (!project) return true;
  if (item.folderId)
    return !project.virtual && !!paths.get(item.folderId)?.some((f) => f.id === project.id);
  return item.repo?.trim() === project.name;
}

export interface FolderNode {
  folder: SidechatFolder | null;
  children: FolderNode[];
  items: SidechatSummary[];
  count: number;
}
export function groupByFolder(
  paths: FolderPaths,
  items: SidechatSummary[],
  project: Project | undefined,
  includeEmpty: boolean,
) {
  const nodes = new Map<string, FolderNode>();
  const root: FolderNode = { folder: null, children: [], items: [], count: 0 };
  const selected = project && !project.virtual ? project.id : undefined;
  function add(path: SidechatFolder[], item?: SidechatSummary) {
    let parent = root;
    const start = selected ? path.findIndex((f) => f.id === selected) + 1 : 0;
    for (const folder of path.slice(start)) {
      let node = nodes.get(folder.id);
      if (!node) {
        node = { folder, children: [], items: [], count: 0 };
        nodes.set(folder.id, node);
        parent.children.push(node);
      }
      if (item) node.count++;
      parent = node;
    }
    if (item) parent.items.push(item);
  }
  if (includeEmpty && !project?.virtual) {
    for (const path of paths.values()) {
      if (!selected || path.some((f) => f.id === selected)) add(path);
    }
  }
  for (const item of items) {
    if (!matchesProject(item, project, paths)) continue;
    root.count++;
    add(item.folderId ? (paths.get(item.folderId) ?? []) : [], item);
  }
  return root;
}
