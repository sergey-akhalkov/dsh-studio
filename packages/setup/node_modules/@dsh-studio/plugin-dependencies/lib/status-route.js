/** The one read-only status route the settings page reads. */
export const DEPENDENCIES_STATUS_ROUTE = '/api/plugins/dsh-studio-dependencies/status';
/** Build the read-only status Fetch route over the runtime snapshot. */
export function createStatusRoute(runtime) {
    return {
        path: DEPENDENCIES_STATUS_ROUTE,
        methods: ['GET'],
        requestBody: 'buffered',
        async fetch(request) {
            if (request.method !== 'GET') {
                return Response.json({ error: 'Only GET is supported.' }, { status: 405 });
            }
            try {
                const payload = await runtime.status();
                return Response.json(payload);
            }
            catch (error) {
                return Response.json({
                    error: 'Dependencies status is unavailable.',
                    detail: error instanceof Error ? error.message : String(error),
                }, { status: 500 });
            }
        },
    };
}
