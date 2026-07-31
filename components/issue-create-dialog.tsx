'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { apiFetch } from '@/lib/api-config';

// Mirrors the length cap enforced by POST /api/projects/[projectId]/issues
const MAX_CONTENT_LENGTH = 5000;

interface IssueProject {
  id: string;
  name: string;
}

interface IssueCreateDialogProps {
  projects: IssueProject[];
  onIssueCreated: (issue: any, project: IssueProject) => void;
  children: React.ReactNode;
}

/**
 * Dialog for logging a new issue against one of an account's projects.
 * @param projects - Projects the issue can be filed against
 * @param onIssueCreated - Receives the created issue and its project so the caller can merge it in
 * @param children - Element used as the dialog trigger
 * @returns Dialog with a project picker and a content field
 */
export function IssueCreateDialog({ projects, onIssueCreated, children }: IssueCreateDialogProps) {
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [projectId, setProjectId] = useState('');
  const [content, setContent] = useState('');

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      setContent('');
      setProjectId(projects.length === 1 ? projects[0].id : '');
    }
    setOpen(nextOpen);
  };

  const handleSubmit = async () => {
    const trimmed = content.trim();
    const project = projects.find((p) => p.id === projectId);
    if (!project || !trimmed) return;

    setSubmitting(true);
    try {
      const response = await apiFetch(`/api/projects/${project.id}/issues`, {
        method: 'POST',
        body: JSON.stringify({ content: trimmed }),
      });
      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(data.error || 'Failed to log issue');
      }

      onIssueCreated(data.issue, project);
      toast.success('Issue logged');
      setOpen(false);
    } catch (error: unknown) {
      // The API explains why it refused (completed project, empty content), so surface that
      toast.error(error instanceof Error ? error.message : 'Failed to log issue');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Log an Issue</DialogTitle>
          <DialogDescription>
            Raise a roadblock against one of this account&apos;s active projects.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="issue-project">Project</Label>
            <Select value={projectId} onValueChange={setProjectId} disabled={submitting}>
              <SelectTrigger id="issue-project" className="w-full">
                <SelectValue placeholder="Select a project" />
              </SelectTrigger>
              <SelectContent>
                {projects.map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    {project.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label htmlFor="issue-content">What is blocking?</Label>
            <Textarea
              id="issue-content"
              value={content}
              onChange={(e) => setContent(e.target.value.slice(0, MAX_CONTENT_LENGTH))}
              placeholder="Describe the issue or roadblock..."
              className="min-h-28"
              disabled={submitting}
            />
            <p className="text-muted-foreground text-right text-xs">
              {content.length}/{MAX_CONTENT_LENGTH}
            </p>
          </div>
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => setOpen(false)} disabled={submitting}>
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={submitting || !projectId || !content.trim()}>
            {submitting ? 'Logging...' : 'Log Issue'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
