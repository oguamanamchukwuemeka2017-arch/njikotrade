import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import "@/lib/meta-pixel";
import { routeTree } from "./routeTree.gen";

export const getRouter = () => {
  // Shared cache policy: read-heavy screens (feed, leaderboard, profiles) reuse
  // cached data instead of re-hitting the database on every mount/tab switch.
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: false,
        refetchOnMount: false,
        retry: 1,
      },
    },
  });

  const router = createRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    defaultPreloadStaleTime: 0,
  });

  return router;
};
