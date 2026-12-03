import { handleStudy, studyDepsFromEnv } from '../src/study/handler.js';

/** Pilot test and questionnaire (public: anyone with the link). Answers go to the Google Sheet; see docs/STUDY.md. */
const deps = studyDepsFromEnv(process.env);
export const GET = (request: Request) => handleStudy(request, deps);
export const POST = (request: Request) => handleStudy(request, deps);
