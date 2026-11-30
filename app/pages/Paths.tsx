import GraphView from "@/components/graph/GraphView";
import { ARRANGE_GRAPH_EVENT } from "@/lib/graph-layout";
import { PathDeleteDialog } from "@/components/PathDeleteDialog";
import QuickCapture from "@/components/QuickCapture";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { HierarchicalPathSelector } from "@/components/HierarchicalPathSelector";
import { useData } from "@/contexts/DataContext";
import { useLensedData } from "@/contexts/LensContext";
import { useToast } from "@/contexts/ToastContext";
import { cn } from "@/lib/cn";
import { DOCK_SELECTED_ROW_CLASS, useDock, useDockSelectedIds } from "@/lib/dock";
import { reportError } from "@/lib/error-store";
import { formatKeybindDisplay, getKeybinds } from "@/lib/keybind-config";
import {
  MAX_DESCRIPTION_LENGTH,
  MAX_TITLE_LENGTH,
  useArchivePath,
  useDeletePathWithMigration,
  useUnarchivePath,
  useUpdatePath,
} from "@/lib/local-mutations";
import type { Path, Step } from "@/types/index";
import {
  Archive,
  ArchiveRestore,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Plus,
  X,
} from "lucide-react";
import { useCallback, useMemo, useState } from "react";

// ─── Main Paths Page ─────────────────────────────────────────────────

export default function Paths() {
  const toast = useToast();
  // The graph, list and counts show the lens; moving and deleting paths work
  // against every path.
  const { activePaths: allActivePaths } = useData();
  const { activePaths, archivedPaths, allSteps } = useLensedData();

  const updatePathMutation = useUpdatePath();
  const archivePathMutation = useArchivePath();
  const unarchivePathMutation = useUnarchivePath();
  const deletePathWithMigrationMutation = useDeletePathWithMigration();

  const [isCreateDialogOpen, setIsCreateDialogOpen] = useState(false);
  const [editingPath, setEditingPath] = useState<string | null>(null);
  const [editPathForm, setEditPathForm] = useState<{
    title: string;
    description: string;
    parentId: string | null;
  }>({ title: "", description: "", parentId: null });
  // Derived, not raw state. Unarchiving the last path empties this view while
  // the toggle that got you here is conditional on something being archived,
  // so a raw flag strands you on "No archived paths" with no way back except a
  // reload. Reading the flag through the count means the view cannot outlive
  // the control that leaves it.
  const [archivedRequested, setShowArchived] = useState(false);
  const showArchived = archivedRequested && (archivedPaths?.length ?? 0) > 0;
  const [deleteDialogPath, setDeleteDialogPath] = useState<Path | null>(null);
  const [showList, setShowList] = useState<boolean>(() => {
    try {
      return localStorage.getItem("voidsteps-paths-list") !== "closed";
    } catch {
      return true;
    }
  });
  const setListOpen = (open: boolean) => {
    setShowList(open);
    try {
      localStorage.setItem("voidsteps-paths-list", open ? "open" : "closed");
    } catch {
      /* ignore */
    }
  };
  const toggleList = () => setListOpen(!showList);

  const sourcePaths = showArchived ? archivedPaths : activePaths;

  const { flattenedPaths, childMap } = useMemo(() => {
    if (!sourcePaths) return { flattenedPaths: [], childMap: new Map() };
    const childMap = new Map<string | null, Path[]>();
    sourcePaths.forEach((path) => {
      const parentId = path.parentId || null;
      const effectiveParentId = sourcePaths.some((p) => p._id === parentId) ? parentId : null;
      if (!childMap.has(effectiveParentId)) childMap.set(effectiveParentId, []);
      childMap.get(effectiveParentId)!.push(path);
    });
    const result: { path: Path; depth: number }[] = [];
    const addPathWithChildren = (path: Path, depth: number) => {
      result.push({ path, depth });
      (childMap.get(path._id) || []).forEach((child) => addPathWithChildren(child, depth + 1));
    };
    (childMap.get(null) || []).forEach((path) => addPathWithChildren(path, 0));
    return { flattenedPaths: result, childMap };
  }, [sourcePaths]);

  const updatePath = async (
    id: string,
    title: string,
    description: string,
    parentId: string | null
  ) => {
    try {
      await updatePathMutation({ id, title, description: description || undefined, parentId });
      setEditingPath(null);
    } catch (error) {
      reportError("mutation", error, { action: "updatePath", pathId: id });
      toast.error("Failed to update path");
    }
  };

  // Nesting is done by dragging a path node onto another in the graph.
  const handleReparent = useCallback(
    async (childId: string, parentId: string | null) => {
      try {
        await updatePathMutation({ id: childId, parentId });
        const child = allActivePaths?.find((p) => p._id === childId);
        const parent = parentId ? allActivePaths?.find((p) => p._id === parentId) : null;
        toast.success(
          parent
            ? `Nested "${child?.title}" under "${parent.title}"`
            : `Made "${child?.title}" a top-level path`
        );
      } catch (error) {
        reportError("mutation", error, { action: "reparentPath", pathId: childId });
        toast.error("Couldn't move that path (would create a loop?)");
      }
    },
    [updatePathMutation, allActivePaths, toast]
  );

  const startEditPath = (path: Path) => {
    setEditingPath(path._id);
    setEditPathForm({
      title: path.title,
      description: path.description || "",
      parentId: path.parentId ?? null,
    });
  };
  const cancelEditPath = () => {
    setEditingPath(null);
    setEditPathForm({ title: "", description: "", parentId: null });
  };

  const handleArchive = async (id: string) => {
    try {
      await archivePathMutation({ id });
    } catch (error) {
      reportError("mutation", error, { action: "archivePath", pathId: id });
      toast.error("Failed to archive path");
    }
  };
  const handleUnarchive = async (id: string) => {
    try {
      await unarchivePathMutation({ id });
    } catch (error) {
      reportError("mutation", error, { action: "unarchivePath", pathId: id });
      toast.error("Failed to unarchive path");
    }
  };
  const handleDeleteConfirm = async (destinationPathId: string | null) => {
    if (!deleteDialogPath) return;
    try {
      await deletePathWithMigrationMutation({ id: deleteDialogPath._id, destinationPathId });
    } catch (error) {
      reportError("mutation", error, { action: "deletePath", pathId: deleteDialogPath._id });
      toast.error("Failed to delete path");
    }
    setDeleteDialogPath(null);
  };

  const getPathStats = (pathId: string) => {
    if (!allSteps) return { total: 0, completed: 0, failed: 0, incomplete: 0 };
    const pathSteps = allSteps.filter((step: Step) => {
      const sid = step.path?._id || (typeof step.pathId === "string" ? step.pathId : null);
      return sid === pathId;
    });
    return {
      total: pathSteps.length,
      completed: pathSteps.filter((s: Step) => s.completed).length,
      failed: pathSteps.filter((s: Step) => s.failed === true).length,
      incomplete: pathSteps.filter((s: Step) => !s.completed && s.failed !== true).length,
    };
  };

  const getStepsInPath = (pathId: string): Step[] => {
    if (!allSteps) return [];
    return allSteps.filter((step: Step) => {
      const sid = step.path?._id || (typeof step.pathId === "string" ? step.pathId : null);
      return sid === pathId;
    });
  };
  const getChildPaths = (pathId: string): Path[] => childMap.get(pathId) || [];
  const getChildPathsCount = (pathId: string) => (childMap.get(pathId) || []).length;

  const archivedCount = archivedPaths?.length ?? 0;

  const dockSelected = useDockSelectedIds();
  const pathById = (id: string) => flattenedPaths.find((f) => f.path._id === id)?.path;
  useDock({
    create: { label: "New path", keyLabel: "p", run: () => setIsCreateDialogOpen(true) },
    buttons: [
      {
        id: "arrange",
        label: "Arrange",
        key: "g",
        run: () => window.dispatchEvent(new Event(ARRANGE_GRAPH_EVENT)),
      },
    ],
    menus: [
      {
        id: "show",
        label: "Show",
        key: "o",
        title: "Show",
        options: [
          // One list at a time beside the graph: pick Active or Archived to
          // show it, pick the one already showing to hide the list.
          {
            id: "active",
            label: "Active",
            active: showList && !showArchived,
            run: () => {
              if (showList && !showArchived) return setListOpen(false);
              setShowArchived(false);
              setListOpen(true);
            },
          },
          ...(archivedCount > 0
            ? [
                {
                  id: "archived",
                  label: "Archived",
                  active: showList && showArchived,
                  run: () => {
                    if (showList && showArchived) return setListOpen(false);
                    setShowArchived(true);
                    setListOpen(true);
                  },
                },
              ]
            : []),
        ],
      },
    ],
    items: showList ? flattenedPaths.map(({ path }) => ({ id: path._id, title: path.title })) : [],
    actions: [
      {
        id: "edit",
        label: "Edit",
        key: "e",
        run: (ids) => {
          const path = pathById(ids[0]);
          if (path) startEditPath(path);
        },
      },
      {
        id: "archive",
        label: showArchived ? "Unarchive" : "Archive",
        key: "a",
        multi: true,
        run: async (ids) => {
          for (const id of ids) await (showArchived ? handleUnarchive(id) : handleArchive(id));
        },
      },
      {
        id: "delete",
        label: "Delete",
        key: "d",
        danger: true,
        // The delete dialog asks where the steps go, so it is the confirmation.
        run: (ids) => {
          const path = pathById(ids[0]);
          if (path) setDeleteDialogPath(path);
        },
      },
    ],
    onOpen: (id) => {
      const path = pathById(id);
      if (path) startEditPath(path);
    },
    noun: "paths",
  });

  return (
    <div className="flex flex-col h-[calc(100vh-7rem)]">
      <div className="flex items-center justify-between mb-4 shrink-0">
        <h1 className="type-page">Paths</h1>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="icon-sm"
            onClick={toggleList}
            title={showList ? "Hide paths list" : "Show paths list"}
          >
            {showList ? (
              <PanelRightClose className="w-4 h-4" />
            ) : (
              <PanelRightOpen className="w-4 h-4" />
            )}
          </Button>
          <Button onClick={() => setIsCreateDialogOpen(true)} size="sm">
            <Plus className="w-4 h-4 mr-2" />
            New Path
            <kbd className="ml-2 hidden sm:inline-flex h-5 items-center rounded bg-primary-foreground/10 px-1.5 type-kbd">
              {formatKeybindDisplay(getKeybinds().quickCreatePath)}
            </kbd>
          </Button>
        </div>
      </div>

      <div className="flex flex-col md:flex-row flex-1 min-h-0 gap-4">
        {/* Graph canvas - primary view. Top half on mobile, left on desktop. */}
        <div className="flex-1 min-h-0 min-w-0">
          <GraphView
            paths={activePaths || []}
            allSteps={allSteps || []}
            sidebarOpen={showList}
            onReparent={handleReparent}
          />
        </div>

        {/* Paths list - bottom on mobile, right side on desktop. */}
        {showList && (
          <aside className="w-full flex-1 min-h-0 md:w-80 md:flex-none flex flex-col pt-3 md:pt-0 md:pl-4">
            <div className="flex items-center justify-between mb-3 shrink-0">
              <h2 className="type-overline text-muted-foreground">
                {showArchived ? "Archived Paths" : "All paths"}
              </h2>
              {archivedCount > 0 && (
                <button
                  onClick={() => setShowArchived(!showArchived)}
                  className="type-meta text-muted-foreground hover:text-foreground transition-colors"
                >
                  {showArchived ? "Hide archived" : `Archived (${archivedCount})`}
                </button>
              )}
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5 pr-1">
              {flattenedPaths.length > 0 ? (
                flattenedPaths.map(({ path, depth }) => {
                  const stats = getPathStats(path._id);
                  const childCount = getChildPathsCount(path._id);
                  const isArchived = showArchived;
                  const isEditing = editingPath === path._id;
                  return (
                    <div
                      key={path._id}
                      data-dock-id={path._id}
                      className={cn(
                        "rounded-lg bg-card shadow-elev-1 p-3 transition-shadow",
                        isArchived ? "opacity-60" : "hover:shadow-elev-2",
                        dockSelected.has(path._id) && DOCK_SELECTED_ROW_CLASS
                      )}
                      style={{ marginLeft: `${depth * 12}px` }}
                    >
                      {isEditing ? (
                        <div
                          className="space-y-2"
                          // Keyboard: Enter saves from anywhere in the form (inside the
                          // parent picker it picks a path instead), Esc cancels.
                          onKeyDown={(e) => {
                            const t = e.target as HTMLElement;
                            // Safari (and the desktop app's WebKit) skips buttons on Tab, so
                            // Tab from the description goes to the parent picker by hand.
                            if (
                              e.key === "Tab" &&
                              !e.shiftKey &&
                              t.getAttribute("placeholder") === "Description (optional)"
                            ) {
                              const trigger =
                                e.currentTarget.querySelector<HTMLElement>("[data-picker-trigger]");
                              if (trigger) {
                                e.preventDefault();
                                trigger.focus();
                              }
                              return;
                            }
                            if (e.key === "Escape") {
                              if (t.closest("[data-picker]")) return;
                              e.preventDefault();
                              e.stopPropagation();
                              cancelEditPath();
                            } else if (e.key === "Enter" && !e.shiftKey) {
                              // Save and Cancel answer for themselves; the closed parent
                              // picker does not, so Enter there saves too (Space opens it).
                              if (t.closest("[data-picker]")) return;
                              if (t.tagName === "BUTTON" && !t.hasAttribute("data-picker-trigger"))
                                return;
                              e.preventDefault();
                              if (editPathForm.title.trim())
                                updatePath(
                                  path._id,
                                  editPathForm.title,
                                  editPathForm.description,
                                  editPathForm.parentId
                                );
                            }
                          }}
                        >
                          <Input
                            autoFocus
                            placeholder="Path title"
                            value={editPathForm.title}
                            onChange={(e) =>
                              setEditPathForm({ ...editPathForm, title: e.target.value })
                            }
                            maxLength={MAX_TITLE_LENGTH}
                            className="h-9 type-body"
                          />
                          <Input
                            placeholder="Description (optional)"
                            value={editPathForm.description}
                            onChange={(e) =>
                              setEditPathForm({ ...editPathForm, description: e.target.value })
                            }
                            maxLength={MAX_DESCRIPTION_LENGTH}
                            className="h-9 type-body"
                          />
                          <HierarchicalPathSelector
                            paths={allActivePaths ?? []}
                            selectedPathId={editPathForm.parentId}
                            onChange={(parentId) => setEditPathForm({ ...editPathForm, parentId })}
                            placeholder="No parent (top level)"
                            allowEmpty
                            excludeIds={[path._id]}
                          />
                          <div className="flex gap-2">
                            <Button
                              size="sm"
                              onClick={() =>
                                updatePath(
                                  path._id,
                                  editPathForm.title,
                                  editPathForm.description,
                                  editPathForm.parentId
                                )
                              }
                              disabled={!editPathForm.title.trim()}
                            >
                              Save
                            </Button>
                            <Button size="sm" variant="outline" onClick={cancelEditPath}>
                              Cancel
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <div className="group">
                          <div className="flex items-start gap-2">
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-1.5">
                                <h3 className="type-title truncate">{path.title}</h3>
                                {isArchived && (
                                  <span className="type-meta px-1 py-0.5 rounded bg-muted text-muted-foreground shrink-0">
                                    Archived
                                  </span>
                                )}
                              </div>
                              {path.description && (
                                <p className="type-meta text-muted-foreground truncate mt-0.5">
                                  {path.description}
                                </p>
                              )}
                            </div>
                            <div className="flex gap-0.5 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
                              {isArchived ? (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => handleUnarchive(path._id)}
                                  className="h-6 w-6 p-0"
                                  title="Unarchive"
                                >
                                  <ArchiveRestore className="w-3.5 h-3.5" />
                                </Button>
                              ) : (
                                <>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => startEditPath(path)}
                                    className="h-6 w-6 p-0"
                                    title="Edit"
                                  >
                                    <Pencil className="w-3.5 h-3.5" />
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => handleArchive(path._id)}
                                    className="h-6 w-6 p-0"
                                    title="Archive"
                                  >
                                    <Archive className="w-3.5 h-3.5" />
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => setDeleteDialogPath(path)}
                                    className="h-6 w-6 p-0"
                                    title="Delete"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </Button>
                                </>
                              )}
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-2 type-meta text-muted-foreground">
                            <span>{stats.completed} done</span>
                            <span>•</span>
                            <span className="text-destructive-ink">{stats.failed} failed</span>
                            <span>•</span>
                            <span>{stats.incomplete} active</span>
                            {childCount > 0 && (
                              <>
                                <span>•</span>
                                <span>{childCount} sub</span>
                              </>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              ) : (
                <div className="type-meta text-muted-foreground text-center py-8">
                  {showArchived ? "No archived paths" : "No paths yet. Create one above."}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {deleteDialogPath && (
        <PathDeleteDialog
          open={!!deleteDialogPath}
          onOpenChange={(open) => {
            if (!open) setDeleteDialogPath(null);
          }}
          path={deleteDialogPath}
          stepsInPath={getStepsInPath(deleteDialogPath._id)}
          childPaths={getChildPaths(deleteDialogPath._id)}
          allPaths={allActivePaths || []}
          onConfirm={handleDeleteConfirm}
        />
      )}

      <QuickCapture kind="path" open={isCreateDialogOpen} onOpenChange={setIsCreateDialogOpen} />
    </div>
  );
}
