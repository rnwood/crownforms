import type { ComponentType } from "react";
import {
  AddRegular,
  ArrowClockwiseRegular,
  ArrowDownloadRegular,
  ArrowLeftRegular,
  BookOpenRegular,
  CheckmarkRegular,
  CodeRegular,
  CopyRegular,
  DatabaseRegular,
  DeleteRegular,
  DocumentBulletListRegular,
  DocumentRegular,
  EditRegular,
  FlowchartRegular,
  FolderRegular,
  FormRegular,
  GridRegular,
  KeyRegular,
  NavigationRegular,
  OpenRegular,
  PaintBrushRegular,
  PanelLeftContractRegular,
  PanelLeftExpandRegular,
  PeopleRegular,
  PeopleTeamRegular,
  PlayRegular,
  PlugConnectedRegular,
  SendRegular,
  ShieldRegular,
  SignOutRegular,
  WrenchRegular,
  type FluentIcon,
} from "@fluentui/react-icons";

const ICONS: Record<string, ComponentType<{ className?: string; style?: React.CSSProperties }>> = {
  overview: GridRegular,
  collapse: PanelLeftContractRegular,
  expand: PanelLeftExpandRegular,
  examples: BookOpenRegular,
  designer: EditRegular,
  forms: FormRegular,
  flows: FlowchartRegular,
  datasources: DatabaseRegular,
  connectors: PlugConnectedRegular,
  themes: PaintBrushRegular,
  containers: FolderRegular,
  roles: ShieldRegular,
  people: PeopleTeamRegular,
  providers: KeyRegular,
  submissions: DocumentBulletListRegular,
  outbox: SendRegular,
  sessions: PeopleRegular,
  maintenance: WrenchRegular,
  refresh: ArrowClockwiseRegular,
  plus: AddRegular,
  "arrow-left": ArrowLeftRegular,
  external: OpenRegular,
  copy: CopyRegular,
  check: CheckmarkRegular,
  download: ArrowDownloadRegular,
  menu: NavigationRegular,
  logout: SignOutRegular,
  play: PlayRegular,
  shield: ShieldRegular,
  trash: DeleteRegular,
  embed: CodeRegular,
  document: DocumentRegular,
};

export function Icon({ name, size = 18, className }: { name: string; size?: number; className?: string }) {
  const Glyph = (ICONS[name] ?? GridRegular) as ComponentType<{
    className?: string;
    style?: React.CSSProperties;
  }>;
  return <Glyph className={className} style={{ fontSize: size, width: size, height: size, flexShrink: 0 }} />;
}

export type { FluentIcon };
