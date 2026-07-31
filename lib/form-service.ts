/**
 * Form response service.
 *
 * Form templates are authored elsewhere; this module only deals with the
 * responses that workflow steps collect against them.
 *
 * Only API routes import this, so the client fallback is the service-role one. Falling back to
 * the browser client would hand every caller a null and turn these into silent no-ops.
 */
import { createAdminSupabaseClient } from './supabase-server';
import { logger } from './debug-logger';

const RESPONSE_SELECT = `*,
   form_templates(id, name, description, fields),
   submitted_by_user:user_profiles!submitted_by(id, name, email)`;

/**
 * Record a filled-in form.
 * @param input Template, answers, submitter and the history entry it belongs to
 * @param supabaseClient Optional client; falls back to the browser client
 * @returns The stored response, or null on failure
 */
export async function submitFormResponse(
  input: {
    formTemplateId: string;
    responseData: Record<string, any>;
    submittedBy: string;
    workflowHistoryId?: string | null;
  },
  supabaseClient?: any,
) {
  const supabase = supabaseClient || createAdminSupabaseClient();
  if (!supabase) return null;

  try {
    const { data, error } = await supabase
      .from('form_responses')
      .insert({
        form_template_id: input.formTemplateId,
        response_data: input.responseData,
        submitted_by: input.submittedBy,
        workflow_history_id: input.workflowHistoryId || null,
      })
      .select(RESPONSE_SELECT)
      .single();

    if (error) throw error;
    return data;
  } catch (error) {
    logger.error(
      'Failed to submit form response',
      { formTemplateId: input.formTemplateId },
      error as Error,
    );
    return null;
  }
}

/**
 * Fetch a single response with its template so the answers can be rendered.
 * @param responseId Response to load
 * @param supabaseClient Optional client; falls back to the browser client
 * @returns The response, or null if it does not exist
 */
export async function getFormResponseById(responseId: string, supabaseClient?: any) {
  const supabase = supabaseClient || createAdminSupabaseClient();
  if (!supabase) return null;

  try {
    const { data, error } = await supabase
      .from('form_responses')
      .select(RESPONSE_SELECT)
      .eq('id', responseId)
      .maybeSingle();

    if (error) throw error;
    return data;
  } catch (error) {
    logger.error('Failed to load form response', { responseId }, error as Error);
    return null;
  }
}

/**
 * Fetch the response attached to a workflow transition.
 * @param historyId workflow_history.id the response was submitted against
 * @param supabaseClient Optional client; falls back to the browser client
 * @returns The response, or null when that step collected no form
 */
export async function getFormResponseByHistoryId(historyId: string, supabaseClient?: any) {
  const supabase = supabaseClient || createAdminSupabaseClient();
  if (!supabase) return null;

  try {
    const { data, error } = await supabase
      .from('form_responses')
      .select(RESPONSE_SELECT)
      .eq('workflow_history_id', historyId)
      .maybeSingle();

    if (error) throw error;
    return data;
  } catch (error) {
    logger.error('Failed to load form response by history id', { historyId }, error as Error);
    return null;
  }
}
