"use client";

import {
  IconDeviceDesktop,
  IconSettings,
  IconActivity,
  IconChartBar,
  IconClipboardCheck,
  IconGitBranch,
  IconSpeakerphone,
  IconRobot,
  IconWorld,
  IconMail,
  IconMessage,
  IconBrandWhatsapp,
  IconCalendarStats,
} from "@tabler/icons-react";

// Menu configuration for Contact Center.
//
// Visibility follows the permission catalogue (lib/authz/permissions.mjs):
// every item names the screen (or screen group) it opens and is shown when
// the user's roles grant that screen or any leaf below it; a group is shown
// when at least one of its items is. The former per-item role lists are gone
// (RBAC Phase 3, the internal documentation).
export const menuConfig = {
  navGroups: [
    {
      label: "AGENT",
      icon: null,
      items: [
        {
          title: "Desktop",
          description: "Customer conversations",
          url: "/agent/desktop",
          icon: IconDeviceDesktop,
          screen: "agent.desktop",
        },
        { title: "AI Copilot", description: "My work and help", url: "/agent/ai-copilot", icon: IconRobot, screen: "agent.ai-copilot" },
        { title: "My Workforce", description: "Shifts and requests", url: "/agent/workforce", icon: IconCalendarStats, screen: "agent.workforce" },
      ],
    },
    {
      label: "SUPERVISOR",
      icon: null,
      items: [
        {
          title: "AI Copilot", description: "Queue insights and help", url: "/supervisor/ai-copilot", icon: IconRobot, screen: "supervisor.ai-copilot",
        },
        {
          title: "Monitoring",
          description: "Live queue activity",
          url: "/supervisor/monitor",
          icon: IconActivity,
          screen: "supervisor.monitor",
        },
        {
          title: "Analytics",
          description: "Performance trends",
          url: "/supervisor/analytics",
          icon: IconChartBar,
          screen: "supervisor.analytics",
        },
        { title: "AI reporting", description: "Conversational reports", url: "/supervisor/ai-reporting", icon: IconRobot, screen: "supervisor.ai-reporting" },
        {
          title: "Quality",
          description: "Reviews and coaching",
          url: "/supervisor/quality",
          icon: IconClipboardCheck,
          screen: "supervisor.quality",
        },
        { title: "Workforce", description: "Staffing and schedules", url: "/supervisor/workforce", icon: IconCalendarStats, screen: "supervisor.workforce" },
        {
          title: "Outbound Dialer",
          description: "Outbound campaigns",
          url: "/supervisor/outbound-dialer",
          icon: IconSpeakerphone,
          // Decision D-13 (2026-09-15): the system admin role includes the dialer.
          screen: "supervisor.outbound-dialer",
        },
      ],
    },
    {
      label: "ADMIN",
      icon: null,
      items: [
        {
          title: "AI Copilot",
          description: "Configuration and help",
          url: "/admin/administration-chat",
          icon: IconRobot,
          screen: "admin.administration-chat",
        },
        {
          title: "Configuration",
          description: "Users and routing",
          url: "/admin/users",
          activeUrls: [
            "/admin/teams", "/admin/queues", "/admin/skills", "/admin/statuses", "/admin/wrapup-codes",
            "/admin/numbers", "/admin/data-sources", "/admin/web-pages", "/admin/media-library",
            "/admin/domains", "/admin/secrets", "/admin/permissions",
          ],
          icon: IconSettings,
          screen: "admin.configuration",
        },
        {
          title: "Automations",
          description: "Flows and forms",
          url: "/admin/call-flows",
          activeUrls: ["/admin/workflows", "/admin/forms"],
          icon: IconGitBranch,
          screen: "admin.automations",
        },
        {
          title: "AI Assistants",
          description: "Assistants and tools",
          url: "/admin/ai-assistants",
          activeUrls: ["/admin/tools-library", "/admin/insights", "/supervisor/scheduled-events", "/admin/mcp-servers"],
          icon: IconRobot,
          screens: ["admin.ai", "supervisor.scheduled-events"],
        },
        {
          title: "Email",
          description: "Mailboxes and delivery",
          url: "/admin/email",
          icon: IconMail,
          screen: "admin.email",
        },
        {
          title: "SMS",
          description: "Numbers and delivery",
          url: "/admin/sms",
          icon: IconMessage,
          screen: "admin.sms",
        },
        {
          title: "WhatsApp",
          description: "Templates and numbers",
          url: "/admin/whatsapp",
          icon: IconBrandWhatsapp,
          screen: "admin.whatsapp",
        },
        {
          title: "Web Widgets",
          description: "Messaging and voice",
          url: "/admin/widgets",
          icon: IconWorld,
          screen: "admin.widgets",
        },
        {
          title: "System",
          description: "Platform settings",
          url: "/admin/system/dashboard",
          activeUrls: ["/admin/system", "/admin/call-generator", "/admin/logging", "/admin/phones-provisioning", "/settings"],
          icon: IconSettings,
          screen: "admin.system",
        },
      ],
    },
  ],
};

/** Screens an item (or group) needs: any of them grants visibility. */
export function menuItemScreens(item) {
  if (!item) return [];
  if (Array.isArray(item.screens)) return item.screens;
  return item.screen ? [item.screen] : [];
}

export default menuConfig;
