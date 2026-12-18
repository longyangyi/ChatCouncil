// 空间名称按 Unicode 字符截断，重复时自动添加编号。
export const WORKSPACE_ICONS = [`space`, `work`, `write`, `study`, `code`, `idea`];

export function normalizeWorkspaceIdentity(workspace) {
  const name =
    typeof workspace.name == `string`
      ? Array.from(workspace.name.trim()).slice(0, 30).join(``)
      : ``;
  const icon =
    typeof workspace.icon == `string` && WORKSPACE_ICONS.includes(workspace.icon)
      ? workspace.icon
      : undefined;
  return {
    ...(name
      ? {
          name,
        }
      : {}),
    ...(icon
      ? {
          icon,
        }
      : {}),
  };
}

export function isWorkspaceNameTaken(name, workspaces, exceptId) {
  const normalized = normalizeWorkspaceIdentity({
    name,
  }).name;
  return (
    !!normalized &&
    workspaces.some((workspace) => workspace.id !== exceptId && workspace.name === normalized)
  );
}

export function uniqueWorkspaceName(name, workspaces) {
  if (!isWorkspaceNameTaken(name, workspaces)) return name;
  const base = name.replace(/ \(\d+\)$/, ``);
  for (let index = 2; ; index++) {
    const suffix = ` (${index})`;
    const candidate = [...base].slice(0, 30 - suffix.length).join(``) + suffix;
    if (!isWorkspaceNameTaken(candidate, workspaces)) return candidate;
  }
}

export function deduplicateWorkspaceNames(workspaces) {
  const seen = new Set();
  const all = [...workspaces];
  return workspaces.map((workspace) => {
    if (!workspace.name) return workspace;
    if (!seen.has(workspace.name)) {
      seen.add(workspace.name);
      return workspace;
    }
    const renamed = {
      ...workspace,
      name: uniqueWorkspaceName(workspace.name, all),
    };
    all.push(renamed);
    return renamed;
  });
}
