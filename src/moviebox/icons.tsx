// The one place that decides the icon set. Screens import from here, so the family or weight
// can change without touching them. Per-icon paths keep unused icons out of the bundle.
// The package's "./lib" entry points at a file it does not ship, so the context is imported directly.
import { IconContext } from "@phosphor-icons/react/dist/lib/context";
import type { IconWeight } from "@phosphor-icons/react/dist/lib/types";
import type { ReactNode } from "react";

export { ArchiveIcon as Archive } from "@phosphor-icons/react/dist/csr/Archive";
export { ArrowLeftIcon as ArrowLeft } from "@phosphor-icons/react/dist/csr/ArrowLeft";
export { ArrowLineDownIcon as ArrowDownToLine } from "@phosphor-icons/react/dist/csr/ArrowLineDown";
export { ArrowSquareOutIcon as ExternalLink } from "@phosphor-icons/react/dist/csr/ArrowSquareOut";
export { ArrowUpIcon as ArrowUp } from "@phosphor-icons/react/dist/csr/ArrowUp";
export { ArrowsClockwiseIcon as RefreshCw } from "@phosphor-icons/react/dist/csr/ArrowsClockwise";
export { ArrowsInSimpleIcon as Minimize2 } from "@phosphor-icons/react/dist/csr/ArrowsInSimple";
export { ArrowsOutSimpleIcon as Maximize2 } from "@phosphor-icons/react/dist/csr/ArrowsOutSimple";
export { BellIcon as Bell } from "@phosphor-icons/react/dist/csr/Bell";
export { BinocularsIcon as Monitor } from "@phosphor-icons/react/dist/csr/Binoculars";
export { BookOpenIcon as BookOpen } from "@phosphor-icons/react/dist/csr/BookOpen";
export { BooksIcon as Library } from "@phosphor-icons/react/dist/csr/Books";
export { CalendarBlankIcon as Calendar } from "@phosphor-icons/react/dist/csr/CalendarBlank";
export { CaretDownIcon as ChevronDown } from "@phosphor-icons/react/dist/csr/CaretDown";
export { CaretLeftIcon as ChevronLeft } from "@phosphor-icons/react/dist/csr/CaretLeft";
export { CaretRightIcon as ChevronRight } from "@phosphor-icons/react/dist/csr/CaretRight";
export { ChatTextIcon as MessageSquare } from "@phosphor-icons/react/dist/csr/ChatText";
export { CheckIcon as Check } from "@phosphor-icons/react/dist/csr/Check";
export { CheckCircleIcon as CheckCircle2 } from "@phosphor-icons/react/dist/csr/CheckCircle";
export { CircleNotchIcon as LoaderCircle } from "@phosphor-icons/react/dist/csr/CircleNotch";
export { ClockIcon as Clock3 } from "@phosphor-icons/react/dist/csr/Clock";
export { ClockCounterClockwiseIcon as History } from "@phosphor-icons/react/dist/csr/ClockCounterClockwise";
export { ClosedCaptioningIcon as Captions } from "@phosphor-icons/react/dist/csr/ClosedCaptioning";
export { CompassIcon as Compass } from "@phosphor-icons/react/dist/csr/Compass";
export { CopyIcon as Copy } from "@phosphor-icons/react/dist/csr/Copy";
export { DotsThreeIcon as MoreHorizontal } from "@phosphor-icons/react/dist/csr/DotsThree";
export { DownloadSimpleIcon as Download } from "@phosphor-icons/react/dist/csr/DownloadSimple";
export { EyeIcon as Eye } from "@phosphor-icons/react/dist/csr/Eye";
export { EyeSlashIcon as EyeOff } from "@phosphor-icons/react/dist/csr/EyeSlash";
export { FilmSlateIcon as Film } from "@phosphor-icons/react/dist/csr/FilmSlate";
export { FireIcon as Flame } from "@phosphor-icons/react/dist/csr/Fire";
export { FolderIcon as Folder } from "@phosphor-icons/react/dist/csr/Folder";
export { FolderOpenIcon as FolderOpen } from "@phosphor-icons/react/dist/csr/FolderOpen";
export { FunnelSimpleIcon as ListFilter } from "@phosphor-icons/react/dist/csr/FunnelSimple";
export { GearSixIcon as Settings } from "@phosphor-icons/react/dist/csr/GearSix";
export { HardDriveIcon as HardDrive } from "@phosphor-icons/react/dist/csr/HardDrive";
export { InfoIcon as Info } from "@phosphor-icons/react/dist/csr/Info";
export { KeyboardIcon as Keyboard } from "@phosphor-icons/react/dist/csr/Keyboard";
export { LightningIcon as Zap } from "@phosphor-icons/react/dist/csr/Lightning";
export { ListBulletsIcon as List } from "@phosphor-icons/react/dist/csr/ListBullets";
export { ListChecksIcon as ListChecks } from "@phosphor-icons/react/dist/csr/ListChecks";
export { LockSimpleIcon as Lock } from "@phosphor-icons/react/dist/csr/LockSimple";
export { MagnifyingGlassIcon as Search } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";
export { MinusIcon as Minus } from "@phosphor-icons/react/dist/csr/Minus";
export { PaletteIcon as Palette } from "@phosphor-icons/react/dist/csr/Palette";
export { PauseIcon as Pause } from "@phosphor-icons/react/dist/csr/Pause";
export { PencilSimpleIcon as Pencil } from "@phosphor-icons/react/dist/csr/PencilSimple";
export { PlayIcon as Play } from "@phosphor-icons/react/dist/csr/Play";
export { PlugsIcon as Plug } from "@phosphor-icons/react/dist/csr/Plugs";
export { PlusIcon as Plus } from "@phosphor-icons/react/dist/csr/Plus";
export { PulseIcon as Activity } from "@phosphor-icons/react/dist/csr/Pulse";
export { QuestionIcon as CircleHelp } from "@phosphor-icons/react/dist/csr/Question";
export { ShieldCheckIcon as ShieldCheck } from "@phosphor-icons/react/dist/csr/ShieldCheck";
export { SidebarSimpleIcon as PanelLeft } from "@phosphor-icons/react/dist/csr/SidebarSimple";
export { SlidersHorizontalIcon as SlidersHorizontal } from "@phosphor-icons/react/dist/csr/SlidersHorizontal";
export { SparkleIcon as Sparkles } from "@phosphor-icons/react/dist/csr/Sparkle";
export { SquaresFourIcon as LayoutGrid } from "@phosphor-icons/react/dist/csr/SquaresFour";
export { StarIcon as Star } from "@phosphor-icons/react/dist/csr/Star";
export { SubtitlesIcon as Subtitles } from "@phosphor-icons/react/dist/csr/Subtitles";
export { TelevisionIcon as Tv } from "@phosphor-icons/react/dist/csr/Television";
export { TranslateIcon as Languages } from "@phosphor-icons/react/dist/csr/Translate";
export { TrashIcon as Trash2 } from "@phosphor-icons/react/dist/csr/Trash";
export { UploadSimpleIcon as Upload } from "@phosphor-icons/react/dist/csr/UploadSimple";
export { WarningIcon as Warning } from "@phosphor-icons/react/dist/csr/Warning";
export { XIcon as X } from "@phosphor-icons/react/dist/csr/X";

export const iconStyles = ["Regular", "Bold", "Duotone", "Filled"] as const;
export type IconStyle = (typeof iconStyles)[number];

// One constant context value per style, so switching styles is the only thing that re-renders icons.
const contexts: Record<IconStyle, { weight: IconWeight }> = {
  Regular: { weight: "regular" },
  Bold: { weight: "bold" },
  Duotone: { weight: "duotone" },
  Filled: { weight: "fill" },
};

export function IconStyleProvider({ style, children }: { style?: string; children: ReactNode }) {
  return (
    <IconContext.Provider value={contexts[style as IconStyle] ?? contexts.Regular}>
      {children}
    </IconContext.Provider>
  );
}
