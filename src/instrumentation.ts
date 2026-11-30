import type { Instrumentation } from "next";
import { describeServerError } from "@/lib/error-report";

/**
 * Phase 11 monitoring: one structured line on the server's error output for every server error
 * (page render, Route Handler, Server Action). The hosting platform's log view keeps it. The line
 * carries the route, the request method, the error class and code and the digest shown to the
 * person, never the request body, query string, headers, cookies or figures (see error-report.ts).
 */
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  console.error(JSON.stringify(describeServerError(error, request, context)));
};
