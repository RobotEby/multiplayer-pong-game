import { fileURLToPath } from "node:url";
import express from "express";
import { router } from "./api/routes.ts";

export const app = express();

app.disable("x-powered-by");
app.use(router);
app.use(
  express.static(fileURLToPath(new URL("../../dist/client", import.meta.url))),
);
