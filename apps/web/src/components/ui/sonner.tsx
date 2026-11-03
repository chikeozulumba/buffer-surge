// App-wide toasts (Sonner), for the outcome of an action: "Connection saved",
// "Copied", "Couldn't refresh trends". Field validation stays inline next
// to the form. Ported from MeetPay's toaster: Sonner keeps stacking,
// swiping and animations; every visual comes from here (`unstyled`), so a
// plain `toast.success(title, { description })` picks it up.
import {
  Alert02Icon,
  AlertCircleIcon,
  Cancel01Icon,
  CheckmarkCircle02Icon,
  InformationCircleIcon,
  Loading03Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { type ComponentProps, useEffect, useId } from "react";
import { Toaster as Sonner, toast as sonnerToast } from "sonner";
import { cn } from "@/lib/utils";

type ToasterProps = ComponentProps<typeof Sonner>;

const icon = (svg: IconSvgElement, className: string) => (
  <HugeiconsIcon icon={svg} size={16} strokeWidth={1.8} className={className} />
);

export function Toaster({ toastOptions, ...props }: ToasterProps) {
  return (
    <Sonner
      position="top-center"
      offset={{ top: 20 }}
      mobileOffset={{ top: 64 }}
      icons={{
        success: icon(CheckmarkCircle02Icon, "text-success"),
        error: icon(AlertCircleIcon, "text-danger"),
        warning: icon(Alert02Icon, "text-warn"),
        info: icon(InformationCircleIcon, "text-ink-2"),
        loading: icon(Loading03Icon, "animate-spin text-ink-3"),
        close: icon(Cancel01Icon, "size-3.5"),
      }}
      toastOptions={{
        unstyled: true,
        ...toastOptions,
        classNames: {
          toast: cn(
            "group relative flex w-full items-center gap-2.5",
            // Flat: solid paper and a hairline, no shadow or blur.
            "rounded-tile border border-line-strong bg-paper px-4 py-3.5",
            "font-sans text-sm font-medium text-ink",
          ),
          // Sonner centres its loader absolutely inside the icon slot, so the slot needs a box of its own.
          icon: "relative flex size-4 shrink-0 items-center justify-center [&_svg]:size-4",
          content: "flex min-w-0 flex-1 flex-col gap-0.5",
          title: "leading-[1.45] text-ink",
          description: "text-xs font-normal leading-4 text-ink-2",
          closeButton: cn(
            "absolute top-1/2 right-2.5 flex size-6 -translate-y-1/2 items-center justify-center rounded-full",
            "text-ink-3 transition-colors hover:bg-canvas hover:text-ink",
          ),
          actionButton:
            "ml-auto shrink-0 rounded-control-sm bg-primary px-3 py-1.5 text-xs font-bold text-on-primary hover:bg-primary-hover",
          cancelButton:
            "shrink-0 rounded-control-sm px-3 py-1.5 text-xs font-semibold text-ink-2 hover:bg-canvas hover:text-ink",
          ...toastOptions?.classNames,
        },
      }}
      {...props}
    />
  );
}

// Toasters inside open modal dialogs, innermost last. A modal <dialog> sits
// in the browser's top layer and makes the rest of the page inert, so the
// app-wide toaster would show underneath it; toasts go to the open dialog's
// own toaster instead.
const modalToasters: string[] = [];

// Rendered by <Modal> while it's open, so toasts show above the dialog.
export function ModalToaster() {
  const id = `modal${useId().replace(/:/g, "")}`;
  useEffect(() => {
    modalToasters.push(id);
    return () => {
      const at = modalToasters.lastIndexOf(id);
      if (at !== -1) modalToasters.splice(at, 1);
    };
  }, [id]);
  return <Toaster id={id} />;
}

type Data = { toasterId?: string } | undefined;
// Aims a toast at the innermost open modal's toaster, unless the caller chose one.
function target<T extends Data>(data: T): T {
  const id = modalToasters.at(-1);
  return id && !data?.toasterId ? ({ ...data, toasterId: id } as T) : data;
}

type SonnerToast = typeof sonnerToast;

// Sonner's `toast`, routed to the open modal's toaster when there is one.
export const toast = Object.assign(
  (message: Parameters<SonnerToast>[0], data?: Parameters<SonnerToast>[1]) =>
    sonnerToast(message, target(data)),
  sonnerToast,
  {
    success: (
      m: Parameters<SonnerToast["success"]>[0],
      d?: Parameters<SonnerToast["success"]>[1],
    ) => sonnerToast.success(m, target(d)),
    error: (m: Parameters<SonnerToast["error"]>[0], d?: Parameters<SonnerToast["error"]>[1]) =>
      sonnerToast.error(m, target(d)),
    info: (m: Parameters<SonnerToast["info"]>[0], d?: Parameters<SonnerToast["info"]>[1]) =>
      sonnerToast.info(m, target(d)),
    warning: (
      m: Parameters<SonnerToast["warning"]>[0],
      d?: Parameters<SonnerToast["warning"]>[1],
    ) => sonnerToast.warning(m, target(d)),
    message: (
      m: Parameters<SonnerToast["message"]>[0],
      d?: Parameters<SonnerToast["message"]>[1],
    ) => sonnerToast.message(m, target(d)),
    loading: (
      m: Parameters<SonnerToast["loading"]>[0],
      d?: Parameters<SonnerToast["loading"]>[1],
    ) => sonnerToast.loading(m, target(d)),
  },
);

// An error's message for a toast description.
export const errorText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");

// A form's submit failed: what failed as the title, the server's reason
// under it. Forms report errors this way rather than inline.
export const toastError = (title: string) => (e: unknown) =>
  toast.error(title, { description: errorText(e) });

// Copies text and says so (or how to copy it by hand). Resolves true when copied.
export async function copyText(value: string, what: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(`${what} copied`);
    return true;
  } catch {
    toast.error(`Couldn't copy the ${what.toLowerCase()}`, {
      description: "Select it and copy it manually.",
    });
    return false;
  }
}
