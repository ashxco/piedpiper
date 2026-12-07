import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { ArchivedThreadsPanel } from "./ArchivedThreadsPanel";

function makeRouter() {
  const rootRoute = createRootRoute();
  const routeTree = rootRoute.addChildren([
    createRoute({ getParentRoute: () => rootRoute, path: "/" }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/settings/archived",
      component: ArchivedThreadsPanel,
    }),
  ]);
  return createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/settings/archived"] }),
  });
}

describe("ArchivedThreadsPanel", () => {
  // The archived-thread selector once returned a fresh array per read, which looped renders.
  it("renders without an endless re-render", async () => {
    await render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={makeRouter()} />
      </QueryClientProvider>,
    );
    await expect.element(page.getByText("No archived threads")).toBeInTheDocument();
  });
});
