import express from "express";
import { router } from "./api/routes.ts";

export const app = express();

app.disable("x-powered-by");
app.use(router);
