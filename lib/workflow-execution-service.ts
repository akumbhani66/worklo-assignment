/**
 * Workflow execution service.
 *
 * Drives a running instance forward. Authoring (templates, nodes, connections)
 * lives in workflow-service; this module only reads the graph an instance
 * captured in started_snapshot and moves tokens through it.
 *
 * Every export takes the caller's Supabase client first: all callers are
 * request handlers that already hold an authenticated one, and execution must
 * never silently fall back to an anonymous client.
 */
import { logger } from './debug-logger';
import { submitFormResponse } from './form-service';

/** Shape the my-approvals and my-projects routes expect back. */
const ACTIVE_STEP_SELECT = `*,
   workflow_instances!inner(
     id, status, project_id, workflow_template_id, current_node_id, started_snapshot,
     projects(id, name, description, status, priority, account_id, accounts(id, name))
   ),
   assigned_user:user_profiles!assigned_user_id(id, name, email)`;

const PROJECT_ASSIGNMENT_SELECT = `*,
   projects!inner(
     id, name, description, status, priority, created_at, account_id,
     estimated_hours, actual_hours, end_date, start_date, accounts(id, name)
   ),
   user_profiles(id, name, email)`;

function isRejection(decision: any) {
  return decision === 'reject' || decision === 'rejected';
}

/**
 * Decide whether a connection's condition admits the decision just made.
 * Conditions are authored either as a bare string ('approve') or as an object
 * keyed by `decision`/`value`, so both are accepted.
 */
function conditionMatches(condition: any, decision: any) {
  if (condition === null || condition === undefined) return false;
  if (typeof condition === 'string') return condition === decision;
  return condition.decision === decision || condition.value === decision;
}

/**
 * Pick the connections to follow out of a node.
 * Conditional edges win when one matches; otherwise the unconditioned edges are
 * the default path. A node with only non-matching conditions is a dead end.
 */
function resolveOutgoing(connections: any[], nodeId: string, decision: any) {
  const outgoing = connections.filter((c) => c.from_node_id === nodeId);
  const matched = outgoing.filter((c) => conditionMatches(c.condition, decision));
  return matched.length > 0 ? matched : outgoing.filter((c) => c.condition == null);
}

function readSnapshot(instance: any) {
  const snapshot = instance?.started_snapshot || {};
  return {
    nodes: (snapshot.nodes || []) as any[],
    connections: (snapshot.connections || []) as any[],
  };
}

/**
 * A sync node must not fire until every branch feeding it has finished.
 * Returns the ids of inbound source nodes that have not completed yet.
 */
async function pendingSyncBranches(
  supabase: any,
  instanceId: string,
  connections: any[],
  syncNodeId: string,
) {
  const inboundNodeIds = connections
    .filter((c) => c.to_node_id === syncNodeId)
    .map((c) => c.from_node_id);

  if (inboundNodeIds.length === 0) return [];

  const { data: completed } = await supabase
    .from('workflow_active_steps')
    .select('node_id')
    .eq('workflow_instance_id', instanceId)
    .eq('status', 'completed')
    .in('node_id', inboundNodeIds);

  const done = new Set((completed || []).map((s: any) => s.node_id));
  return inboundNodeIds.filter((id) => !done.has(id));
}

/**
 * Start a workflow for a project.
 * @param supabase Authenticated Supabase client
 * @param projectId Project the workflow governs
 * @param workflowTemplateId Template to instantiate
 * @param userId user_profiles.id of whoever started it
 * @returns { success, instance } or { success: false, error }
 */
export async function startWorkflowForProject(
  supabase: any,
  projectId: string,
  workflowTemplateId: string,
  userId: string,
) {
  if (!supabase) return { success: false, error: 'Database connection failed' };

  try {
    const [{ data: project }, { data: template }, { data: existing }] = await Promise.all([
      supabase.from('projects').select('id, name').eq('id', projectId).maybeSingle(),
      supabase
        .from('workflow_templates')
        .select('id, name, description')
        .eq('id', workflowTemplateId)
        .maybeSingle(),
      supabase
        .from('workflow_instances')
        .select('id')
        .eq('project_id', projectId)
        .eq('status', 'active')
        .maybeSingle(),
    ]);

    if (!project) return { success: false, error: 'Project not found' };
    if (!template) return { success: false, error: 'Workflow template not found' };
    if (existing) return { success: false, error: 'This project already has an active workflow' };

    const [{ data: nodes }, { data: connections }] = await Promise.all([
      supabase.from('workflow_nodes').select('*').eq('workflow_template_id', workflowTemplateId),
      supabase
        .from('workflow_connections')
        .select('*')
        .eq('workflow_template_id', workflowTemplateId),
    ]);

    const startNode = (nodes || []).find((n: any) => n.node_type === 'start');
    if (!startNode) {
      return { success: false, error: 'Workflow template has no start node' };
    }

    const { data: instance, error } = await supabase
      .from('workflow_instances')
      .insert({
        workflow_template_id: workflowTemplateId,
        project_id: projectId,
        current_node_id: startNode.id,
        status: 'active',
        // Freeze the graph so template edits never re-route a live workflow.
        started_snapshot: { template, nodes: nodes || [], connections: connections || [] },
      })
      .select('*')
      .single();

    if (error) throw error;

    await supabase.from('workflow_active_steps').insert({
      workflow_instance_id: instance.id,
      node_id: startNode.id,
      assigned_user_id: userId,
      branch_id: 'main',
      status: 'active',
    });

    return { success: true, instance };
  } catch (error) {
    logger.error('Failed to start workflow for project', { projectId }, error as Error);
    return { success: false, error: 'Failed to start workflow' };
  }
}

/**
 * Complete one step and hand the workflow to whatever comes next.
 *
 * Supports parallel branches: a node may fan out to several successors, each of
 * which becomes its own active step. `activeStepId` names the step to advance;
 * passing null falls back to the instance's current_node_id for older callers
 * that predate parallel execution.
 *
 * @param supabase Authenticated Supabase client
 * @param instanceId Workflow instance to advance
 * @param activeStepId Step being completed, or null for the legacy path
 * @param userId user_profiles.id of the actor
 * @param decision Outcome used to pick a conditional branch, e.g. 'approve'
 * @param feedback Free-text note recorded on the transition
 * @param formResponseId Existing form response to attach, if any
 * @param assignedUserId Fallback assignee for every new step
 * @param formData Answers to persist when the step collects a form inline
 * @param assignedUsersPerNode Per-successor assignees, keyed by node id
 * @returns { success, nextNode, newActiveSteps } or { success: false, error }
 */
export async function progressWorkflowStep(
  supabase: any,
  instanceId: string,
  activeStepId: string | null,
  userId: string,
  decision?: any,
  feedback?: string | null,
  formResponseId?: string | null,
  assignedUserId?: string | null,
  formData?: Record<string, any> | null,
  assignedUsersPerNode?: Record<string, string> | null,
) {
  if (!supabase) return { success: false, error: 'Database connection failed' };

  try {
    const { data: instance, error: instanceError } = await supabase
      .from('workflow_instances')
      .select('*')
      .eq('id', instanceId)
      .maybeSingle();

    if (instanceError) throw instanceError;
    if (!instance) return { success: false, error: 'Workflow instance not found' };
    if (instance.status !== 'active') {
      return { success: false, error: 'Workflow is no longer active' };
    }

    const { nodes, connections } = readSnapshot(instance);

    let step: any = null;
    if (activeStepId) {
      const { data } = await supabase
        .from('workflow_active_steps')
        .select('*')
        .eq('id', activeStepId)
        .maybeSingle();
      step = data;
    } else if (instance.current_node_id) {
      // Parallel branches can put more than one step on the same node, so take
      // the oldest rather than asking for a single row and erroring out.
      const { data } = await supabase
        .from('workflow_active_steps')
        .select('*')
        .eq('workflow_instance_id', instanceId)
        .eq('node_id', instance.current_node_id)
        .eq('status', 'active')
        .order('created_at', { ascending: true })
        .limit(1);

      // Instances started before active steps existed only have current_node_id.
      step = data?.[0] || { id: null, node_id: instance.current_node_id, branch_id: 'main' };
    }

    if (!step) return { success: false, error: 'No active step to progress' };

    const currentNode = nodes.find((n) => n.id === step.node_id);
    if (!currentNode) {
      return { success: false, error: 'Current node is missing from the workflow snapshot' };
    }

    let responseId = formResponseId || null;
    if (!responseId && formData && currentNode.config?.form_template_id) {
      const response = await submitFormResponse(
        {
          formTemplateId: currentNode.config.form_template_id,
          responseData: formData,
          submittedBy: userId,
        },
        supabase,
      );
      responseId = response?.id || null;
    }

    const completedAt = new Date().toISOString();
    if (step.id) {
      await supabase
        .from('workflow_active_steps')
        .update({ status: 'completed', completed_at: completedAt })
        .eq('id', step.id);
    }

    const outgoing = resolveOutgoing(connections, currentNode.id, decision);

    if (currentNode.node_type === 'end' || outgoing.length === 0) {
      if (currentNode.node_type !== 'end') {
        return { success: false, error: 'No outgoing transition matches this decision' };
      }

      await supabase
        .from('workflow_instances')
        .update({ status: 'completed', completed_at: completedAt })
        .eq('id', instanceId);

      return { success: true, nextNode: null, newActiveSteps: [] };
    }

    const transitionType = isRejection(decision) ? 'rejection' : 'normal';
    const newActiveSteps: any[] = [];
    let firstNode: any = null;

    for (let i = 0; i < outgoing.length; i++) {
      const connection = outgoing[i];
      const targetNode = nodes.find((n) => n.id === connection.to_node_id);
      if (!targetNode) continue;

      const { data: historyEntry } = await supabase
        .from('workflow_history')
        .insert({
          workflow_instance_id: instanceId,
          from_node_id: currentNode.id,
          to_node_id: targetNode.id,
          transitioned_by: userId,
          notes: feedback || null,
          transition_type: transitionType,
          form_response_id: responseId,
        })
        .select('id')
        .single();

      // The response is written before the history row exists, so close the
      // link back the other way once we have an id.
      if (responseId && historyEntry) {
        await supabase
          .from('form_responses')
          .update({ workflow_history_id: historyEntry.id })
          .eq('id', responseId)
          .is('workflow_history_id', null);
      }

      if (targetNode.node_type === 'sync') {
        const pending = await pendingSyncBranches(supabase, instanceId, connections, targetNode.id);
        if (pending.length > 0) {
          logger.debug('Sync node still waiting on branches', {
            instanceId,
            nodeId: targetNode.id,
            pending: pending.length,
          });
          continue;
        }
      }

      const { data: created } = await supabase
        .from('workflow_active_steps')
        .insert({
          workflow_instance_id: instanceId,
          node_id: targetNode.id,
          assigned_user_id: assignedUsersPerNode?.[targetNode.id] || assignedUserId || null,
          // A fan-out starts genuinely independent branches; a single successor
          // stays on the branch it came from.
          branch_id: outgoing.length > 1 ? `${step.branch_id || 'main'}-${i}` : step.branch_id,
          status: 'active',
        })
        .select('*')
        .single();

      if (created) newActiveSteps.push(created);
      if (!firstNode) firstNode = targetNode;
    }

    // current_node_id is the single-path view of a possibly parallel workflow;
    // the first successor keeps legacy screens pointing somewhere sensible.
    if (firstNode) {
      await supabase
        .from('workflow_instances')
        .update({ current_node_id: firstNode.id })
        .eq('id', instanceId);
    }

    if (await isWorkflowComplete(supabase, instanceId)) {
      await supabase
        .from('workflow_instances')
        .update({ status: 'completed', completed_at: new Date().toISOString() })
        .eq('id', instanceId);
    }

    return { success: true, nextNode: firstNode, newActiveSteps };
  } catch (error) {
    logger.error('Failed to progress workflow step', { instanceId }, error as Error);
    return { success: false, error: 'Failed to progress workflow' };
  }
}

/**
 * Steps currently awaiting action on an instance.
 * @param supabase Authenticated Supabase client
 * @param instanceId Workflow instance to inspect
 * @returns Active steps with their assignee resolved, or []
 */
export async function getActiveSteps(supabase: any, instanceId: string) {
  if (!supabase) return [];

  try {
    const { data, error } = await supabase
      .from('workflow_active_steps')
      .select('*, assigned_user:user_profiles!assigned_user_id(id, name, email)')
      .eq('workflow_instance_id', instanceId)
      .eq('status', 'active')
      .order('created_at', { ascending: true });

    if (error) throw error;
    return data || [];
  } catch (error) {
    logger.error('Failed to load active steps', { instanceId }, error as Error);
    return [];
  }
}

/**
 * Active steps plus the sync nodes that are blocked on unfinished branches.
 *
 * Waiting steps are derived rather than stored: workflow_active_steps.status
 * only allows active/completed/skipped, and a sync node gets no row at all
 * until every inbound branch has landed.
 * @param supabase Authenticated Supabase client
 * @param instanceId Workflow instance to inspect
 * @returns Active steps, followed by synthetic entries with status 'waiting'
 */
export async function getAllActiveAndWaitingSteps(supabase: any, instanceId: string) {
  if (!supabase) return [];

  try {
    const active = await getActiveSteps(supabase, instanceId);

    const { data: instance } = await supabase
      .from('workflow_instances')
      .select('started_snapshot')
      .eq('id', instanceId)
      .maybeSingle();

    const { nodes, connections } = readSnapshot(instance);
    const activeNodeIds = new Set(active.map((s: any) => s.node_id));
    const waiting: any[] = [];

    for (const node of nodes.filter((n) => n.node_type === 'sync')) {
      if (activeNodeIds.has(node.id)) continue;

      const inboundCount = connections.filter((c) => c.to_node_id === node.id).length;
      const pending = await pendingSyncBranches(supabase, instanceId, connections, node.id);

      // Some branches have landed but not all. None landed means the node has
      // simply not been reached yet, which is not the same as waiting.
      if (pending.length === 0 || pending.length === inboundCount) continue;

      waiting.push({
        id: null,
        workflow_instance_id: instanceId,
        node_id: node.id,
        status: 'waiting',
        branch_id: 'main',
        waiting_on: pending,
      });
    }

    return [...active, ...waiting];
  } catch (error) {
    logger.error('Failed to load active and waiting steps', { instanceId }, error as Error);
    return [];
  }
}

/**
 * Whether an instance has run out of work.
 * @param supabase Authenticated Supabase client
 * @param instanceId Workflow instance to inspect
 * @returns true when the instance is marked completed or has no active steps
 */
export async function isWorkflowComplete(supabase: any, instanceId: string) {
  if (!supabase) return false;

  try {
    const { data: instance } = await supabase
      .from('workflow_instances')
      .select('status')
      .eq('id', instanceId)
      .maybeSingle();

    if (!instance) return false;
    if (instance.status !== 'active') return true;

    const { count, error } = await supabase
      .from('workflow_active_steps')
      .select('id', { count: 'exact', head: true })
      .eq('workflow_instance_id', instanceId)
      .eq('status', 'active');

    if (error) throw error;
    return (count || 0) === 0;
  } catch (error) {
    logger.error('Failed to check workflow completion', { instanceId }, error as Error);
    return false;
  }
}

/**
 * Approval steps a user is on the hook for.
 *
 * A step counts when it is assigned to the user directly or when its node
 * targets a role the user currently holds.
 * @param supabase Authenticated Supabase client
 * @param userId user_profiles.id to look up
 * @returns Instance-shaped approval rows, matching the superadmin branch
 */
export async function getUserPendingApprovals(supabase: any, userId: string) {
  if (!supabase) return [];

  try {
    const { data: userRoles } = await supabase
      .from('user_roles')
      .select('role_id')
      .eq('user_id', userId)
      .is('removed_at', null);

    const roleIds = new Set((userRoles || []).map((r: any) => r.role_id));

    const { data: steps, error } = await supabase
      .from('workflow_active_steps')
      .select(ACTIVE_STEP_SELECT)
      .eq('status', 'active');

    if (error) throw error;

    return (steps || [])
      .map((step: any) => {
        const instance = step.workflow_instances;
        if (!instance || instance.status !== 'active') return null;

        // Node metadata comes from the snapshot, not a FK join: the template
        // node may have been edited or removed since the instance started.
        const { nodes } = readSnapshot(instance);
        const node = nodes.find((n) => n.id === step.node_id);
        if (!node || node.node_type !== 'approval') return null;

        const mine = step.assigned_user_id === userId || roleIds.has(node.entity_id);
        if (!mine) return null;

        return {
          ...instance,
          workflow_nodes: node,
          projects: instance.projects,
          active_step_id: step.id,
          current_node_id: step.node_id,
          assigned_user: step.assigned_user || null,
        };
      })
      .filter(Boolean);
  } catch (error) {
    logger.error('Failed to load pending approvals', { userId }, error as Error);
    return [];
  }
}

/**
 * Projects a user is assigned to and still has work on.
 * @param supabase Authenticated Supabase client
 * @param userId user_profiles.id to look up
 * @returns Assignment rows with project and assignee attached, or []
 */
export async function getUserActiveProjects(supabase: any, userId: string) {
  if (!supabase) return [];

  try {
    const { data, error } = await supabase
      .from('project_assignments')
      .select(PROJECT_ASSIGNMENT_SELECT)
      .eq('user_id', userId)
      .is('removed_at', null);

    if (error) throw error;

    return (data || [])
      .filter((assignment: any) => {
        const projects = assignment.projects;
        const project = Array.isArray(projects) ? projects[0] : projects;
        return project && project.status !== 'complete';
      })
      .map((assignment: any) => ({
        ...assignment,
        assigned_user: assignment.user_profiles
          ? {
              id: assignment.user_profiles.id,
              name: assignment.user_profiles.name,
              email: assignment.user_profiles.email,
            }
          : undefined,
      }));
  } catch (error) {
    logger.error('Failed to load active projects for user', { userId }, error as Error);
    return [];
  }
}
