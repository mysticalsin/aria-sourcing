"use client";

import { PageHeader } from "@/components/app/page-header";
import { AccountPage } from "@/components/account/account-page";

export default function MyAccountPage() {
  return (
    <div>
      <PageHeader
        eyebrow="Account"
        title="My account"
        description="Your name, job title and photo as your teammates see them, your password, and what you used this month."
      />
      <AccountPage />
    </div>
  );
}
