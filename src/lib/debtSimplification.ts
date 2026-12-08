// The debt simplification lives with the Edge Functions' shared code, so the app's settlement plan
// preview and the plan the server saves (finalize-settlement-round) are worked out by one implementation.
export * from '../../supabase/functions/_shared/debt-simplification.ts'
