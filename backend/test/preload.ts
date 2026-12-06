import { setCompanyTestIsolation } from "../src/company/company-runtime-config";

// Opt unit tests into in-memory Company isolation without NODE_ENV branches in production code.
setCompanyTestIsolation(true);
