import { createFileRoute } from "@tanstack/react-router";
import { AuthCallbackPage } from "@/routes/auth_.callback";

export const Route = createFileRoute("/auth_/native-callback")({
  head: () => ({
    meta: [
      { title: "Return to app · NjikoTrade" },
      {
        name: "description",
        content: "Returning your Google sign-in to the NjikoTrade Android app.",
      },
      { property: "og:title", content: "Return to app · NjikoTrade" },
      {
        property: "og:description",
        content: "Returning your Google sign-in to the NjikoTrade Android app.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: NativeAuthCallbackPage,
});

function NativeAuthCallbackPage() {
  return <AuthCallbackPage forceNative />;
}
