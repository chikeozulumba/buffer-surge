import { createProxy } from "./proxy.ts";

export default createProxy() satisfies ExportedHandler<{ API_ORIGIN: string }>;
