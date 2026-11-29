import { Alert, AlertButton, Linking } from "react-native";
import { act, render, fireEvent, waitFor } from "@testing-library/react-native";
import { onlineManager } from "@tanstack/react-query";

import NotificationSettingsScreen from "@/app/(protected)/notification-settings";
import { queryKeys } from "@/lib/queryKeys";

import {
  buildFakeSupabase,
  buildWrapper,
  makeQueryBuilder,
  makeQueryClient,
} from "../test-utils/render";

// The global useTheme stub hands back a fresh object — and so fresh setters —
// on every render, which nothing can assert against.
const mockSetHapticsEnabled = jest.fn();
const mockSetColorMode = jest.fn();
let mockColorMode = "system";
jest.mock("@/hooks/useTheme", () => ({
  useTheme: () =>
    require("../test-utils/theme").stubTheme({
      colorMode: mockColorMode,
      setHapticsEnabled: (v: boolean) => mockSetHapticsEnabled(v),
      setColorMode: (m: string) => mockSetColorMode(m),
    }),
}));

// The OS permission state, and the re-registration that follows a grant, are
// `usePushPermission`'s job and have their own suite.
jest.mock("@/hooks/usePushPermission", () => ({
  usePushPermission: jest.fn(),
}));

const { usePushPermission } = require("@/hooks/usePushPermission") as {
  usePushPermission: jest.Mock;
};

const STORED = {
  reminders_enabled: true,
  nudges_enabled: true,
  social_enabled: false,
  timezone: "Europe/Warsaw",
  quiet_start: null,
  quiet_end: null,
};

function setup(
  permission: { granted: boolean; canAskAgain: boolean } | null = {
    granted: true,
    canAskAgain: false,
  },
  stored: typeof STORED | Record<string, unknown> = STORED,
) {
  usePushPermission.mockReturnValue(permission);
  const qb = makeQueryBuilder({ data: stored, error: null });
  const supabase = buildFakeSupabase({ fromImpl: jest.fn(() => qb) });
  const queryClient = makeQueryClient();
  queryClient.setQueryData(queryKeys.notificationPrefs("user-1"), stored);
  const { Wrapper } = buildWrapper({ supabase, queryClient });
  return { qb, supabase, Wrapper };
}

/** Press a button by its label in the most recent `Alert.alert` call. */
function pressAlertButton(label: string) {
  const calls = (Alert.alert as jest.Mock).mock.calls;
  const buttons = calls[calls.length - 1][2] as AlertButton[];
  const button = buttons.find((b) => b.text === label);
  if (!button) {
    throw new Error(
      `No "${label}" button. Saw: ${buttons.map((b) => b.text).join(", ")}`,
    );
  }
  button.onPress?.();
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  jest
    .spyOn(Linking, "openSettings")
    .mockImplementation(() => Promise.resolve());
});
afterEach(() => jest.restoreAllMocks());

describe("Notification settings — preferences", () => {
  it("shows each switch at its stored value", async () => {
    const { Wrapper } = setup();
    const { getByLabelText } = await render(<NotificationSettingsScreen />, {
      wrapper: Wrapper,
    });

    await waitFor(() =>
      expect(getByLabelText("Reminders").props.value).toBe(true),
    );
    expect(getByLabelText("Nudges").props.value).toBe(true);
    expect(getByLabelText("Buddy activity").props.value).toBe(false);
  });

  it("writes the column behind the switch that moved", async () => {
    const { qb, Wrapper } = setup();
    const { getByLabelText } = await render(<NotificationSettingsScreen />, {
      wrapper: Wrapper,
    });

    await fireEvent(getByLabelText("Nudges"), "valueChange", false);

    await waitFor(() =>
      expect(qb.update).toHaveBeenCalledWith({ nudges_enabled: false }),
    );
  });

  it("turns a switch that was off back on", async () => {
    const { qb, Wrapper } = setup();
    const { getByLabelText } = await render(<NotificationSettingsScreen />, {
      wrapper: Wrapper,
    });

    await fireEvent(getByLabelText("Buddy activity"), "valueChange", true);

    await waitFor(() =>
      expect(qb.update).toHaveBeenCalledWith({ social_enabled: true }),
    );
  });
});

describe("Notification settings — the OS permission", () => {
  it("offers a way back when the system is blocking delivery", async () => {
    // Someone who tapped "Don't Allow" once has no route back inside the app,
    // and the whole feature looks broken rather than switched off.
    const { Wrapper } = setup({ granted: false, canAskAgain: false });
    const { getByLabelText } = await render(<NotificationSettingsScreen />, {
      wrapper: Wrapper,
    });

    await fireEvent.press(getByLabelText("Open Settings"));

    expect(Linking.openSettings).toHaveBeenCalled();
  });

  it("says nothing about permission once it is granted", async () => {
    const { Wrapper } = setup({ granted: true, canAskAgain: false });
    const { queryByLabelText } = await render(<NotificationSettingsScreen />, {
      wrapper: Wrapper,
    });

    expect(queryByLabelText("Open Settings")).toBeNull();
  });

  it("leaves the switches usable while permission is denied", async () => {
    // `notification_prefs` is per account, not per device: these switches also
    // govern the person's other phones, so a block here must not disable them.
    const { qb, Wrapper } = setup({ granted: false, canAskAgain: false });
    const { getByLabelText } = await render(<NotificationSettingsScreen />, {
      wrapper: Wrapper,
    });

    await fireEvent(getByLabelText("Nudges"), "valueChange", false);

    await waitFor(() =>
      expect(qb.update).toHaveBeenCalledWith({ nudges_enabled: false }),
    );
  });

  it("shows nothing either way until the permission has been read", async () => {
    // `null` is "not asked yet", which must not render as "blocked" for the
    // frame before the check resolves.
    const { Wrapper } = setup(null);
    const { queryByLabelText } = await render(<NotificationSettingsScreen />, {
      wrapper: Wrapper,
    });

    expect(queryByLabelText("Open Settings")).toBeNull();
  });
});

// Per device, like Haptics and the accent: it needs no connection and no
// account, and every phone the person signs in on keeps its own.
describe("Notification settings — appearance", () => {
  afterEach(async () => {
    mockColorMode = "system";
    // The screen is still mounted here and reads the online state.
    await act(() => onlineManager.setOnline(true));
  });

  it.each([
    ["System", "system"],
    ["Light", "light"],
    ["Dark", "dark"],
  ])("marks %s as the current choice when it is", async (label, mode) => {
    mockColorMode = mode;
    const { Wrapper } = setup();
    const { getByRole, getAllByRole } = await render(
      <NotificationSettingsScreen />,
      {
        wrapper: Wrapper,
      },
    );

    const checked = getAllByRole("radio").filter(
      (r) => r.props.accessibilityState?.checked,
    );
    expect(checked).toHaveLength(1);
    expect(
      getByRole("radio", { name: label }).props.accessibilityState,
    ).toEqual(expect.objectContaining({ checked: true }));
  });

  it.each([
    ["Light", "light"],
    ["Dark", "dark"],
    ["System", "system"],
  ])("switches to %s", async (label, mode) => {
    mockColorMode = label === "System" ? "dark" : "system";
    const { Wrapper } = setup();
    const { getByRole } = await render(<NotificationSettingsScreen />, {
      wrapper: Wrapper,
    });

    await fireEvent.press(getByRole("radio", { name: label }));

    expect(mockSetColorMode).toHaveBeenCalledWith(mode);
  });

  it("works offline", async () => {
    await act(() => onlineManager.setOnline(false));
    const { Wrapper } = setup();
    const { getByRole } = await render(<NotificationSettingsScreen />, {
      wrapper: Wrapper,
    });

    const light = getByRole("radio", { name: "Light" });
    expect(light.props.accessibilityState?.disabled).toBeFalsy();
    await fireEvent.press(light);

    expect(mockSetColorMode).toHaveBeenCalledWith("light");
  });
});

describe("Notification settings — feedback and account", () => {
  it("carries the haptics switch, which is per device", async () => {
    const { Wrapper } = setup();
    const { getByLabelText } = await render(<NotificationSettingsScreen />, {
      wrapper: Wrapper,
    });

    await fireEvent(getByLabelText("Haptics"), "valueChange", false);

    expect(mockSetHapticsEnabled).toHaveBeenCalledWith(false);
  });

  it("asks before signing out", async () => {
    const { supabase, Wrapper } = setup();
    const { getByLabelText } = await render(<NotificationSettingsScreen />, {
      wrapper: Wrapper,
    });

    await fireEvent.press(getByLabelText("Log out"));

    expect(Alert.alert).toHaveBeenCalled();
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
  });

  it("signs out once confirmed", async () => {
    const { supabase, Wrapper } = setup();
    const { getByLabelText } = await render(<NotificationSettingsScreen />, {
      wrapper: Wrapper,
    });

    await fireEvent.press(getByLabelText("Log out"));
    pressAlertButton("Log out");

    await waitFor(() => expect(supabase.auth.signOut).toHaveBeenCalledTimes(1));
  });

  it("stays put when the sign-out is cancelled", async () => {
    const { supabase, Wrapper } = setup();
    const { getByLabelText } = await render(<NotificationSettingsScreen />, {
      wrapper: Wrapper,
    });

    await fireEvent.press(getByLabelText("Log out"));
    pressAlertButton("Cancel");

    expect(supabase.auth.signOut).not.toHaveBeenCalled();
  });
});

describe("Notification settings — quiet hours", () => {
  const at = (h: number, m: number) => new Date(2026, 9, 8, h, m);
  const QUIET = { ...STORED, quiet_start: "22:00:00", quiet_end: "07:00:00" };
  const renderScreen = async (stored: Record<string, unknown> = STORED) => {
    const { qb, Wrapper } = setup(undefined, stored);
    return {
      qb,
      ...(await render(<NotificationSettingsScreen />, { wrapper: Wrapper })),
    };
  };

  it("is off, with no times, when none are stored", async () => {
    const { getByLabelText, queryByText } = await renderScreen();
    expect(getByLabelText("Quiet hours").props.value).toBe(false);
    expect(queryByText("From")).toBeNull();
  });

  it("switching it on stores 22:00 to 07:00", async () => {
    const { getByLabelText, qb } = await renderScreen();

    await fireEvent(getByLabelText("Quiet hours"), "valueChange", true);

    await waitFor(() =>
      expect(qb.update).toHaveBeenCalledWith({
        quiet_start: "22:00",
        quiet_end: "07:00",
      }),
    );
  });

  it("switching it off clears both times", async () => {
    const { getByLabelText, qb } = await renderScreen(QUIET);
    expect(getByLabelText("Quiet hours").props.value).toBe(true);

    await fireEvent(getByLabelText("Quiet hours"), "valueChange", false);

    await waitFor(() =>
      expect(qb.update).toHaveBeenCalledWith({
        quiet_start: null,
        quiet_end: null,
      }),
    );
  });

  it("writes a new start or end time", async () => {
    const { getByText, getAllByTestId, qb } = await renderScreen(QUIET);
    expect(getByText("From")).toBeTruthy();
    const [from, to] = getAllByTestId("date-time-picker");

    await fireEvent(from, "change", { type: "set" }, at(21, 30));
    await waitFor(() =>
      expect(qb.update).toHaveBeenCalledWith({ quiet_start: "21:30" }),
    );

    await fireEvent(to, "change", { type: "set" }, at(6, 0));
    await waitFor(() =>
      expect(qb.update).toHaveBeenCalledWith({ quiet_end: "06:00" }),
    );
  });

  it("refuses a start equal to the end, which the database rejects", async () => {
    const { getAllByTestId, qb } = await renderScreen(QUIET);
    const [from] = getAllByTestId("date-time-picker");

    await fireEvent(from, "change", { type: "set" }, at(7, 0));

    expect(qb.update).not.toHaveBeenCalled();
  });
});

describe("Notification settings — the tour", () => {
  it("offers the tour again", async () => {
    const router = require("expo-router").__router as { push: jest.Mock };
    const { Wrapper } = setup();
    const { getByRole } = await render(<NotificationSettingsScreen />, {
      wrapper: Wrapper,
    });

    await fireEvent.press(getByRole("button", { name: "Show the tour again" }));

    expect(router.push).toHaveBeenCalledWith("/tour-replay");
  });
});
