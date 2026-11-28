// Temporary native ingress hold for the three staging Chat handlers only.
// This source is outside the automatic Edge deployment directory.
declare const Deno: {
  env: { get(name: string): string | undefined };
  serve(handler: (request: Request) => Response): void;
};

const stagingOrigin = 'https://xsgzxadwuxuziubglvps.supabase.co';
const headers = {
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  Allow: 'POST, OPTIONS',
};

function isStagingProject(projectUrl: string | undefined): boolean {
  if (!projectUrl) return false;
  try {
    const project = new URL(projectUrl);
    return project.origin === stagingOrigin && project.pathname === '/' &&
      !project.search && !project.hash && !project.username && !project.password;
  } catch {
    return false;
  }
}

function errorResponse(status: number, code: string, retryable: boolean): Response {
  return new Response(JSON.stringify({ code, error: code, retryable }), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json' },
  });
}

const targetVerified = isStagingProject(Deno.env.get('SUPABASE_URL'));

Deno.serve((request) => {
  if (!targetVerified) return errorResponse(503, 'CHAT_MAINTENANCE_TARGET_UNVERIFIED', false);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return errorResponse(405, 'METHOD_NOT_ALLOWED', false);
  return errorResponse(503, 'CHAT_MAINTENANCE_HELD', true);
});

export {};
