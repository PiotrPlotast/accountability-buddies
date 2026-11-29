import { Platform, Text, processColor } from "react-native";
import { render } from "@testing-library/react-native";
import * as AppleAuthentication from "expo-apple-authentication";

import AppTextInput from "@/app/components/ui/AppTextInput";
import AppleAuth from "@/app/components/auth/AppleAuth";
import DialogShell from "@/app/components/ui/DialogShell";
import PrimaryButton from "@/app/components/ui/PrimaryButton";
import ToggleRow from "@/app/components/settings/ToggleRow";
import TimePicker from "@/app/components/habits/TimePicker";
import ProgressRing from "@/app/components/dashboard/ProgressRing";
import PhotoImage from "@/app/components/dashboard/PhotoImage";
import PublicLayout from "@/app/(public)/_layout";
import WelcomeScreen from "@/app/(public)/welcome";
import { accentsFor } from "@/lib/accents";
import { schemeColors } from "@/lib/colors";
import { formatReminderTime } from "@/lib/reminderTime";

import { buildFakeSupabase, buildWrapper } from "../test-utils/render";
import { setStubScheme } from "../test-utils/theme";

// Everything that paints a palette colour as a real value — a prop or an
// inline style rather than a class — used to read one static dark object.
// With the stub in light mode, none of them may still paint a dark value.
const light = schemeColors.light;
const lightAccent = accentsFor("light")[0];

const stackProps: Record<string, unknown>[] = [];
jest.mock("expo-router", () => {
  const React = require("react");
  const Stack = function Stack(props: Record<string, unknown>) {
    stackProps.push(props);
    return React.createElement(React.Fragment, null, props.children);
  };
  Stack.Screen = function StackScreen() {
    return null;
  };
  return { Stack };
});

const flat = (style: unknown) =>
  Object.assign({}, ...[style].flat(Infinity).filter(Boolean));

beforeEach(() => setStubScheme("light"));
afterEach(() => setStubScheme("dark"));

describe("in light mode", () => {
  it("dims a text field's placeholder with the light text-dim", async () => {
    const { getByPlaceholderText } = await render(
      <AppTextInput placeholder="hi" />,
    );
    expect(getByPlaceholderText("hi").props.placeholderTextColor).toBe(
      light.textDim,
    );
  });

  // The host switch carries the colours under iOS's names: `tintColor` is
  // the off track, `onTintColor` the on track.
  it("draws a switch's off track and thumb from the light palette", async () => {
    const { getByLabelText } = await render(
      <ToggleRow label="Haptics" value={false} onValueChange={jest.fn()} />,
    );
    const toggle = getByLabelText("Haptics");
    expect(toggle.props.tintColor).toBe(light.surface2);
    expect(toggle.props.onTintColor).toBe(lightAccent.dim);
    expect(toggle.props.thumbTintColor).toBe(light.textDim);
  });

  it("asks iOS for the light time picker", async () => {
    jest.replaceProperty(Platform, "OS", "ios");
    const { getByTestId } = await render(
      <TimePicker label="Reminder" value="08:30" onChange={jest.fn()} />,
    );
    expect(getByTestId("date-time-picker").props.themeVariant).toBe("light");
  });

  it("greys an unfilled button with the light surface", async () => {
    const { getByRole } = await render(
      <PrimaryButton label="Save" onPress={jest.fn()} filled={false} />,
    );
    expect(flat(getByRole("button").props.style).backgroundColor).toBe(
      light.surface,
    );
  });

  // Whatever sits on an accent fill takes the on-accent colour (white on light
  // mode's deep accents), whichever colour the page is.
  it("spins a busy button's indicator in the on-accent colour", async () => {
    const { getByTestId } = await render(
      <PrimaryButton label="Save" onPress={jest.fn()} filled busy />,
    );
    expect(getByTestId("primary-button-spinner").props.color).toBe(
      light.onAccent,
    );
  });

  it("draws accent-coloured text in the text shade", async () => {
    const { getByText } = await render(<WelcomeScreen />);
    expect(flat(getByText("tiny crew.").props.style).color).toBe(
      lightAccent.text,
    );
  });

  it("writes Android's reminder time in the accent's text shade", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    const { getByText } = await render(
      <TimePicker label="Reminder" value="08:30" onChange={jest.fn()} />,
    );
    expect(flat(getByText(formatReminderTime("08:30")).props.style).color).toBe(
      lightAccent.text,
    );
  });

  it("dims behind a dialog with the light backdrop", async () => {
    const { getByRole } = await render(
      <DialogShell
        isVisible
        onRequestClose={jest.fn()}
        onBackdropPress={jest.fn()}
        backdropLabel="Cancel"
      >
        <Text>Card</Text>
      </DialogShell>,
    );
    expect(
      flat(getByRole("button", { name: "Cancel" }).props.style).backgroundColor,
    ).toBe(light.backdrop);
  });

  it("shows a photo still being signed as a light empty tile", async () => {
    const { container } = await render(
      <PhotoImage path="u/g/1.jpg" url={undefined} />,
    );
    const [image] = container.queryAll(
      (n) => n.props.accessibilityIgnoresInvertColors === true,
    );
    // expo-image hands its background to the native view as a colour int.
    expect(image.props.backgroundColor).toBe(processColor(light.surface));
  });

  // A white Sign in with Apple button on a white page has no edge at all.
  it("uses Apple's black sign-in button", async () => {
    jest.replaceProperty(Platform, "OS", "ios");
    const { Wrapper } = buildWrapper({ supabase: buildFakeSupabase() });
    const { getByRole } = await render(<AppleAuth onError={jest.fn()} />, {
      wrapper: Wrapper,
    });
    expect(
      getByRole("button", { name: "Sign in with Apple" }).props.buttonStyle,
    ).toBe(AppleAuthentication.AppleAuthenticationButtonStyle.BLACK);
  });

  it("draws the progress ring's track in the light border", async () => {
    const { container } = await render(<ProgressRing progress={0.5} />);
    const [track] = container.queryAll((n) => n.type === "RNSVGCircle");
    expect(track.props.stroke.payload).toBe(processColor(light.border));
  });

  it("paints the signed-out stack's chrome light", async () => {
    stackProps.length = 0;
    await render(<PublicLayout />);
    const options = stackProps[0].screenOptions as {
      headerStyle: { backgroundColor: string };
      headerTintColor: string;
      contentStyle: { backgroundColor: string };
    };
    expect(options.headerStyle.backgroundColor).toBe(light.background);
    expect(options.headerTintColor).toBe(light.text);
    expect(options.contentStyle.backgroundColor).toBe(light.background);
  });
});

// Dark mode keeps the white Apple button: it reads as the second option on
// the near-black page without competing with the accent-filled one above.
describe("in dark mode", () => {
  beforeEach(() => setStubScheme("dark"));

  it("keeps Apple's white sign-in button", async () => {
    jest.replaceProperty(Platform, "OS", "ios");
    const { Wrapper } = buildWrapper({ supabase: buildFakeSupabase() });
    const { getByRole } = await render(<AppleAuth onError={jest.fn()} />, {
      wrapper: Wrapper,
    });
    expect(
      getByRole("button", { name: "Sign in with Apple" }).props.buttonStyle,
    ).toBe(AppleAuthentication.AppleAuthenticationButtonStyle.WHITE);
  });
});

// `accent.hex` is a fill and `accent.text` the accent drawn as text, an icon,
// a spinner or a tint. They are equal today, but an accent bright enough to
// be a good fill on white is unreadable as text there, so every text use goes
// through `accent.text` and a fresh `color: accent.hex` is caught here.
describe("accent colour as text", () => {
  // No Node types in this project, so the two calls are typed by hand.
  const fs = require("fs") as {
    readdirSync(
      dir: string,
      opts: { withFileTypes: true },
    ): { name: string; isDirectory(): boolean }[];
    readFileSync(file: string, encoding: "utf8"): string;
  };
  const files: string[] = [];
  const walk = (dir: string) =>
    fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else if (p.endsWith(".tsx")) files.push(p);
    });
  walk("app");

  it("never paints text, icons or tints with the fill shade", () => {
    const offenders = files.flatMap((file) =>
      fs
        .readFileSync(file, "utf8")
        .split("\n")
        .map((line, i) => ({ file, line, n: i + 1 }))
        .filter(({ line }) =>
          /(\bcolor(=\{|:\s)|tintColor=\{)[^\n]*accent\.hex/.test(line),
        )
        .map(({ file, n }) => `${file}:${n}`),
    );
    expect(offenders).toEqual([]);
  });
});
