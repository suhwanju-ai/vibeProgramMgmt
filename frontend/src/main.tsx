import "./index.css";

import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter } from "react-router";
import { RouterProvider } from "react-router/dom";

import { createQueryClient } from "./api/query-client";
import { watchResetLink } from "./features/auth/reset-link";
import { routes } from "./routes";

const queryClient = createQueryClient();
watchResetLink();
const router = createBrowserRouter(routes);

const root = document.getElementById("root");
if (!root) throw new Error("#root가 없습니다.");

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
