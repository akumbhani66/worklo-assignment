/**
 * Workflow authoring and instance service.
 *
 * Covers the template side (templates, nodes, connections) and the lifecycle of
 * a single instance (start, handoff, history). Step-by-step execution across
 * parallel branches lives in workflow-execution-service.
 *
 * Only API routes import this, so the client fallback is the service-role one. Falling back to
 * the browser client would hand every caller a null and turn these into silent no-ops.
 */
import { createAdminSupabaseClient } from './supabase-server';
import { logger } from './debug-logger';

/**
 * Split an editor node payload into real columns plus the JSONB `config` blob.
 *
 * workflow_nodes only has label/node_type/entity_id. Canvas coordinates, form
 * wiring and free-form settings have no columns of their own, so they ride
 * along in config.
 */
function splitNodePayload(input: any) {
  const { label, node_type, entity_id, workflow_template_id, ...config } = input || {};

  const columns: any = {};
  if (label !== undefined) columns.label = label;
  if (node_type !== undefined) columns.node_type = node_type;
  if (entity_id !== undefined) columns.entity_id = entity_id;

  return { columns, config };
}

/**
 * workflow_connections.condition is TEXT, but the editor works with objects.
 * We store JSON and hand callers back the parsed value.
 */
function serializeCondition(condition: any): string | null {
  if (condition === null || condition === undefined) return null;
  return typeof condition === 'string' ? condition : JSON.stringify(condition);
}

function parseCondition(condition: any) {
  if (typeof condition !== 'string') return condition ?? null;
  try {
    return JSON.parse(condition);
  } catch (e) {
    // Older rows stored a bare string like 'approved'; keep them usable.
    return condition;
  }
}

function withParsedConditions(connections: any[]) {
  return (connections || []).map((c) => ({ ...c, condition: parseCondition(c.condition) }));
}

/**
 * List templates that are publishable to end users.
 * @param supabaseClient Optional client; falls back to the browser client
 * @returns Active templates, newest first, or [] when unavailable
 */
export async function getWorkflowTemplates(supabaseClient?: any) {
  const supabase = supabaseClient || createAdminSupabaseClient();
  if (!supabase) return [];

  try {
    const { data, error } = await supabase
      .from('workflow_templates')
      .select('*')
      .eq('is_active', true)
      .order('created_at', { ascending: false });

    if (error) throw error;
    return data || [];
  } catch (error) {
    logger.error('Failed to load workflow templates', {}, error as Error);
    return [];
  }
}

/**
 * List every template including drafts. Admin surfaces only.
 * @param supabaseClient Optional client; falls back to the browser client
 * @returns All templates, newest first, or [] when unavailable
 */
export async function getAllWorkflowTemplates(supabaseClient?: any) {
  const supabase = supabaseClient || createAdminSupabaseClient();
  if (!supabase) return [];

  try {
    const { data, error } = await supabase
      .from('workflow_templates')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) throw error;
    return data || [];
  } catch (error) {
    logger.error('Failed to load all workflow templates', {}, error as Error);
    return [];
  }
}

/**
 * Fetch a template together with its graph.
 * @param templateId Template to load
 * @param supabaseClient Optional client; falls back to the browser client
 * @returns Template with nodes and connections attached, or null
 */
export async function getWorkflowTemplateById(templateId: string, supabaseClient?: any) {
  const supabase = supabaseClient || createAdminSupabaseClient();
  if (!supabase) return null;

  try {
    const [templateResult, nodesResult, connectionsResult] = await Promise.all([
      supabase.from('workflow_templates').select('*').eq('id', templateId).maybeSingle(),
      supabase
        .from('workflow_nodes')
        .select('*')
        .eq('workflow_template_id', templateId)
        .order('created_at', { ascending: true }),
      supabase.from('workflow_connections').select('*').eq('workflow_template_id', templateId),
    ]);

    if (templateResult.error) throw templateResult.error;
    if (!templateResult.data) return null;

    return {
      ...templateResult.data,
      nodes: nodesResult.data || [],
      connections: withParsedConditions(connectionsResult.data || []),
    };
  } catch (error) {
    logger.error('Failed to load workflow template', { templateId }, error as Error);
    return null;
  }
}

/**
 * Create a draft template. Templates start inactive so a half-built graph
 * cannot be picked up by a project.
 * @param name Template name
 * @param description Optional description
 * @param createdBy user_profiles.id of the author
 * @param supabaseClient Optional client; falls back to the browser client
 * @returns The created template, or null on failure
 */
export async function createWorkflowTemplate(
  name: string,
  description: string | null,
  createdBy: string,
  supabaseClient?: any,
) {
  const supabase = supabaseClient || createAdminSupabaseClient();
  if (!supabase) return null;

  try {
    const { data, error } = await supabase
      .from('workflow_templates')
      .insert({ name, description, created_by: createdBy, is_active: false })
      .select('*')
      .single();

    if (error) throw error;
    return data;
  } catch (error) {
    logger.error('Failed to create workflow template', { name }, error as Error);
    return null;
  }
}

/**
 * Patch a template's metadata or activation state.
 * @param templateId Template to update
 * @param updates Partial set of name/description/is_active
 * @param supabaseClient Optional client; falls back to the browser client
 * @returns The updated template, or null if it does not exist
 */
export async function updateWorkflowTemplate(
  templateId: string,
  updates: any,
  supabaseClient?: any,
) {
  const supabase = supabaseClient || createAdminSupabaseClient();
  if (!supabase) return null;

  try {
    const { data, error } = await supabase
      .from('workflow_templates')
      .update(updates)
      .eq('id', templateId)
      .select('*')
      .maybeSingle();

    if (error) throw error;
    return data;
  } catch (error) {
    logger.error('Failed to update workflow template', { templateId }, error as Error);
    return null;
  }
}

/**
 * Retire a template.
 *
 * workflow_instances references templates with ON DELETE RESTRICT, so a
 * template that has ever been started cannot be removed. Those instances keep
 * running off their started_snapshot, so we deactivate instead — the template
 * disappears from pickers without breaking live work.
 * @param templateId Template to delete
 * @param supabaseClient Optional client; falls back to the browser client
 * @returns true if the template was deleted or deactivated
 */
export async function deleteWorkflowTemplate(templateId: string, supabaseClient?: any) {
  const supabase = supabaseClient || createAdminSupabaseClient();
  if (!supabase) return false;

  try {
    const { error } = await supabase.from('workflow_templates').delete().eq('id', templateId);
    if (!error) return true;

    // 23503 is a foreign key violation, i.e. instances still point at it.
    if (error.code !== '23503') throw error;

    logger.info('Template still in use, deactivating instead of deleting', { templateId });
    const deactivated = await updateWorkflowTemplate(templateId, { is_active: false }, supabase);
    return Boolean(deactivated);
  } catch (error) {
    logger.error('Failed to delete workflow template', { templateId }, error as Error);
    return false;
  }
}

/**
 * Add a node to a template's graph.
 * @param templateId Template that owns the node
 * @param input Node payload from the editor
 * @param supabaseClient Optional client; falls back to the browser client
 * @returns The created node, or null on failure
 */
export async function createWorkflowNode(templateId: string, input: any, supabaseClient?: any) {
  const supabase = supabaseClient || createAdminSupabaseClient();
  if (!supabase) return null;

  const { columns, config } = splitNodePayload(input);

  try {
    const { data, error } = await supabase
      .from('workflow_nodes')
      .insert({ workflow_template_id: templateId, ...columns, config })
      .select('*')
      .single();

    if (error) throw error;
    return data;
  } catch (error) {
    logger.error('Failed to create workflow node', { templateId }, error as Error);
    return null;
  }
}

/**
 * Patch a node.
 * @param nodeId Node to update
 * @param updates Partial node payload from the editor
 * @param supabaseClient Optional client; falls back to the browser client
 * @returns The updated node, or null if it does not exist
 */
export async function updateWorkflowNode(nodeId: string, updates: any, supabaseClient?: any) {
  const supabase = supabaseClient || createAdminSupabaseClient();
  if (!supabase) return null;

  const { columns, config } = splitNodePayload(updates);
  const patch: any = { ...columns };

  try {
    // The editor sends partial config (a drag only sends coordinates), so merge
    // into the stored blob rather than replacing it and losing form wiring.
    if (Object.keys(config).length > 0) {
      const { data: existing } = await supabase
        .from('workflow_nodes')
        .select('config')
        .eq('id', nodeId)
        .maybeSingle();

      patch.config = { ...(existing?.config || {}), ...config };
    }

    const { data, error } = await supabase
      .from('workflow_nodes')
      .update(patch)
      .eq('id', nodeId)
      .select('*')
      .maybeSingle();

    if (error) throw error;
    return data;
  } catch (error) {
    logger.error('Failed to update workflow node', { nodeId }, error as Error);
    return null;
  }
}

/**
 * Remove a node. Its connections cascade away with it.
 * @param nodeId Node to delete
 * @param supabaseClient Optional client; falls back to the browser client
 * @returns true on success
 */
export async function deleteWorkflowNode(nodeId: string, supabaseClient?: any) {
  const supabase = supabaseClient || createAdminSupabaseClient();
  if (!supabase) return false;

  try {
    const { error } = await supabase.from('workflow_nodes').delete().eq('id', nodeId);
    if (error) throw error;
    return true;
  } catch (error) {
    logger.error('Failed to delete workflow node', { nodeId }, error as Error);
    return false;
  }
}

/**
 * Connect two nodes in a template's graph.
 * @param templateId Template that owns both nodes
 * @param fromNodeId Source node
 * @param toNodeId Target node
 * @param condition Optional branch condition, stored as JSON
 * @param supabaseClient Optional client; falls back to the browser client
 * @returns The created connection with its condition parsed back out
 */
export async function createWorkflowConnection(
  templateId: string,
  fromNodeId: string,
  toNodeId: string,
  condition?: any,
  supabaseClient?: any,
) {
  const supabase = supabaseClient || createAdminSupabaseClient();
  if (!supabase) return null;

  try {
    const { data, error } = await supabase
      .from('workflow_connections')
      .insert({
        workflow_template_id: templateId,
        from_node_id: fromNodeId,
        to_node_id: toNodeId,
        condition: serializeCondition(condition),
      })
      .select('*')
      .single();

    if (error) throw error;
    return { ...data, condition: parseCondition(data.condition) };
  } catch (error) {
    logger.error('Failed to create workflow connection', { templateId }, error as Error);
    return null;
  }
}

/**
 * Remove a connection between two nodes.
 * @param connectionId Connection to delete
 * @param supabaseClient Optional client; falls back to the browser client
 * @returns true on success
 */
export async function deleteWorkflowConnection(connectionId: string, supabaseClient?: any) {
  const supabase = supabaseClient || createAdminSupabaseClient();
  if (!supabase) return false;

  try {
    const { error } = await supabase.from('workflow_connections').delete().eq('id', connectionId);
    if (error) throw error;
    return true;
  } catch (error) {
    logger.error('Failed to delete workflow connection', { connectionId }, error as Error);
    return false;
  }
}

/**
 * Start an instance of a template against a project or task.
 *
 * The template graph is copied into started_snapshot at start time so later
 * edits to the template never rewrite the path a live instance is walking.
 * @param input workflowTemplateId, startNodeId, and exactly one of projectId/taskId
 * @param supabaseClient Optional client; falls back to the browser client
 * @returns The created instance, or null on failure
 */
export async function startWorkflowInstance(
  input: {
    workflowTemplateId: string;
    projectId?: string | null;
    taskId?: string | null;
    startNodeId: string;
  },
  supabaseClient?: any,
) {
  const supabase = supabaseClient || createAdminSupabaseClient();
  if (!supabase) return null;

  try {
    const template = await getWorkflowTemplateById(input.workflowTemplateId, supabase);
    if (!template) {
      logger.error('Cannot start instance, template not found', {
        templateId: input.workflowTemplateId,
      });
      return null;
    }

    const { data: instance, error } = await supabase
      .from('workflow_instances')
      .insert({
        workflow_template_id: input.workflowTemplateId,
        project_id: input.projectId || null,
        task_id: input.taskId || null,
        current_node_id: input.startNodeId,
        status: 'active',
        started_snapshot: {
          template: { id: template.id, name: template.name, description: template.description },
          nodes: template.nodes,
          connections: template.connections,
        },
      })
      .select('*')
      .single();

    if (error) throw error;

    const { error: stepError } = await supabase.from('workflow_active_steps').insert({
      workflow_instance_id: instance.id,
      node_id: input.startNodeId,
      branch_id: 'main',
      status: 'active',
    });

    if (stepError) {
      // The instance is usable via current_node_id, so log and carry on rather
      // than leaving the caller with nothing.
      logger.error('Failed to seed first active step', { instanceId: instance.id }, stepError);
    }

    return instance;
  } catch (error) {
    logger.error(
      'Failed to start workflow instance',
      { templateId: input.workflowTemplateId },
      error as Error,
    );
    return null;
  }
}

/**
 * Fetch an instance with its template, subject and current node.
 * @param instanceId Instance to load
 * @param supabaseClient Optional client; falls back to the browser client
 * @returns The instance, or null if it does not exist
 */
export async function getWorkflowInstanceById(instanceId: string, supabaseClient?: any) {
  const supabase = supabaseClient || createAdminSupabaseClient();
  if (!supabase) return null;

  try {
    const { data, error } = await supabase
      .from('workflow_instances')
      .select(
        `*,
         workflow_templates(id, name, description),
         projects(id, name, status, account_id),
         current_node:workflow_nodes!current_node_id(id, label, node_type, entity_id, config)`,
      )
      .eq('id', instanceId)
      .maybeSingle();

    if (error) throw error;
    return data;
  } catch (error) {
    logger.error('Failed to load workflow instance', { instanceId }, error as Error);
    return null;
  }
}

/**
 * Move an instance to another node and record who handed it over.
 *
 * Takes the caller's client first because every caller is a request handler
 * that already holds an authenticated one.
 * @param supabase Authenticated Supabase client
 * @param input Handoff details, including the target node
 * @returns The workflow_history row created, or null on failure
 */
export async function handoffWorkflow(
  supabase: any,
  input: {
    instanceId: string;
    toNodeId: string;
    handedOffBy: string;
    handedOffTo?: string | null;
    formResponseId?: string | null;
    notes?: string | null;
    outOfOrder?: boolean;
  },
) {
  if (!supabase) return null;

  try {
    const { data: instance, error: instanceError } = await supabase
      .from('workflow_instances')
      .select('id, current_node_id, status')
      .eq('id', input.instanceId)
      .maybeSingle();

    if (instanceError) throw instanceError;
    if (!instance || !instance.current_node_id) {
      logger.error('Cannot hand off, instance has no current node', {
        instanceId: input.instanceId,
      });
      return null;
    }

    const { data: historyEntry, error: historyError } = await supabase
      .from('workflow_history')
      .insert({
        workflow_instance_id: input.instanceId,
        from_node_id: instance.current_node_id,
        to_node_id: input.toNodeId,
        transitioned_by: input.handedOffBy,
        notes: input.notes || null,
        transition_type: 'normal',
        out_of_order: input.outOfOrder || false,
        form_response_id: input.formResponseId || null,
      })
      .select('*')
      .single();

    if (historyError) throw historyError;

    await supabase
      .from('workflow_active_steps')
      .update({ status: 'completed', completed_at: new Date().toISOString() })
      .eq('workflow_instance_id', input.instanceId)
      .eq('node_id', instance.current_node_id)
      .eq('status', 'active');

    await supabase.from('workflow_active_steps').insert({
      workflow_instance_id: input.instanceId,
      node_id: input.toNodeId,
      assigned_user_id: input.handedOffTo || null,
      branch_id: 'main',
      status: 'active',
    });

    await supabase
      .from('workflow_instances')
      .update({ current_node_id: input.toNodeId })
      .eq('id', input.instanceId);

    return historyEntry;
  } catch (error) {
    logger.error('Failed to hand off workflow', { instanceId: input.instanceId }, error as Error);
    return null;
  }
}

/**
 * Nodes reachable from an instance's current position.
 *
 * Read from started_snapshot rather than the template so the answer stays
 * stable even if the template has been re-wired since the instance started.
 * @param instanceId Instance to inspect
 * @param supabaseClient Optional client; falls back to the browser client
 * @returns Candidate next nodes, each carrying the condition that leads to it
 */
export async function getNextAvailableNodes(instanceId: string, supabaseClient?: any) {
  const supabase = supabaseClient || createAdminSupabaseClient();
  if (!supabase) return [];

  try {
    const { data: instance, error } = await supabase
      .from('workflow_instances')
      .select('id, current_node_id, started_snapshot')
      .eq('id', instanceId)
      .maybeSingle();

    if (error) throw error;
    if (!instance || !instance.current_node_id) return [];

    const snapshot = instance.started_snapshot || {};
    const nodes: any[] = snapshot.nodes || [];
    const connections: any[] = snapshot.connections || [];

    return connections
      .filter((c) => c.from_node_id === instance.current_node_id)
      .map((c) => {
        const node = nodes.find((n) => n.id === c.to_node_id);
        return node
          ? { ...node, connection_id: c.id, condition: parseCondition(c.condition) }
          : null;
      })
      .filter(Boolean);
  } catch (error) {
    logger.error('Failed to resolve next workflow nodes', { instanceId }, error as Error);
    return [];
  }
}

/**
 * Full transition log for an instance, oldest first.
 * @param instanceId Instance to inspect
 * @param supabaseClient Optional client; falls back to the browser client
 * @returns History rows with both endpoints and the actor resolved, or []
 */
export async function getWorkflowHistory(instanceId: string, supabaseClient?: any) {
  const supabase = supabaseClient || createAdminSupabaseClient();
  if (!supabase) return [];

  try {
    const { data, error } = await supabase
      .from('workflow_history')
      .select(
        `*,
         from_node:workflow_nodes!from_node_id(id, label, node_type),
         to_node:workflow_nodes!to_node_id(id, label, node_type),
         transitioned_by_user:user_profiles!transitioned_by(id, name, email)`,
      )
      .eq('workflow_instance_id', instanceId)
      .order('created_at', { ascending: true });

    if (error) throw error;
    return data || [];
  } catch (error) {
    logger.error('Failed to load workflow history', { instanceId }, error as Error);
    return [];
  }
}
