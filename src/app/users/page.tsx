"use client";

import { PageHeader } from "@/components/app/page-header";
import { UsersDashboard } from "@/components/users/users-dashboard";

export default function UsersPage() {
  return (
    <div>
      <PageHeader
        eyebrow="System"
        title="Users"
        description="Who uses ARIA: each person's role, AI spend against their monthly quota, the candidates they sourced and their LinkedIn outreach. Add a user and send them their invitation link."
      />
      <UsersDashboard />
    </div>
  );
}
