const { NextResponse } = require('next/server');
const { config } = require('@/lib/config');

/**
 * Block destructive mutations when demo mode is enabled.
 * Returns a NextResponse to short-circuit the route, or null to proceed.
 *
 * @param {string} action - Label for the blocked action (logging / message only)
 * @returns {import('next/server').NextResponse | null}
 */
function checkDemoModeForDestructiveAction(action) {
  if (!config.demo?.enabled) {
    return null;
  }

  return NextResponse.json(
    {
      error: 'This action is disabled in demo mode',
      action,
    },
    { status: 403 },
  );
}

exports.checkDemoModeForDestructiveAction = checkDemoModeForDestructiveAction;
