"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { PageSkeleton } from "./ui";

/** Client redirect for a static export: keeps the query string and hash. */
export function Redirect({ to }: { to: string }) {
  const router = useRouter();
  useEffect(() => { router.replace(to + window.location.search + window.location.hash); }, [router, to]);
  return <PageSkeleton />;
}
