/**
 * A stand-in for the PostgREST query builder.
 *
 * The services take an optional trailing Supabase client so callers can hand in whichever one
 * suits their context. That seam is what makes them testable without a database — these tests
 * pass a fake client in through the same parameter the API routes use.
 */

export interface RecordedCall {
  table: string;
  op: 'select' | 'insert' | 'update' | 'delete';
  columns?: string;
  payload?: any;
  /** Every filter applied, as [method, column, value] — e.g. ['is', 'removed_at', null] */
  filters: Array<[string, string, any]>;
}

export interface MockResult {
  data: any;
  error: any;
}

type Responder = (call: RecordedCall) => MockResult;

/**
 * Build a fake Supabase client that records what it was asked to do
 * @param responder - Decides the result for each call, based on the recorded operation
 * @returns The fake client plus the list of calls made through it
 */
export function createSupabaseMock(responder: Responder) {
  const calls: RecordedCall[] = [];

  function from(table: string) {
    const call: RecordedCall = { table, op: 'select', filters: [] };
    calls.push(call);

    const builder: any = {
      // select() after update() must not clobber the operation - it only names the returning columns
      select(columns?: string) {
        call.columns = columns;
        return builder;
      },
      insert(payload: any) {
        call.op = 'insert';
        call.payload = payload;
        return builder;
      },
      update(payload: any) {
        call.op = 'update';
        call.payload = payload;
        return builder;
      },
      delete() {
        call.op = 'delete';
        return builder;
      },
      eq(column: string, value: any) {
        call.filters.push(['eq', column, value]);
        return builder;
      },
      is(column: string, value: any) {
        call.filters.push(['is', column, value]);
        return builder;
      },
      in(column: string, value: any) {
        call.filters.push(['in', column, value]);
        return builder;
      },
      neq(column: string, value: any) {
        call.filters.push(['neq', column, value]);
        return builder;
      },
      gte(column: string, value: any) {
        call.filters.push(['gte', column, value]);
        return builder;
      },
      lte(column: string, value: any) {
        call.filters.push(['lte', column, value]);
        return builder;
      },
      order() {
        return builder;
      },
      limit() {
        return builder;
      },
      maybeSingle() {
        return Promise.resolve(responder(call));
      },
      single() {
        return Promise.resolve(responder(call));
      },
      // Awaiting the builder itself is how supabase-js terminates a query
      then(onFulfilled: any, onRejected: any) {
        return Promise.resolve(responder(call)).then(onFulfilled, onRejected);
      },
    };

    return builder;
  }

  return { client: { from } as any, calls };
}

/** Find the recorded call against a table, optionally narrowed to one operation. */
export function callFor(calls: RecordedCall[], table: string, op?: RecordedCall['op']) {
  return calls.find((c) => c.table === table && (!op || c.op === op));
}

/** True when a filter with this method/column/value was applied. */
export function hasFilter(
  call: RecordedCall | undefined,
  method: string,
  column: string,
  value: any,
) {
  return !!call?.filters.some(([m, c, v]) => m === method && c === column && v === value);
}
