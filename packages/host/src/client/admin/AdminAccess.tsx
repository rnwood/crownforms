import {
  Badge,
  Button,
  Text,
  Toolbar,
  ToolbarButton,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { ArrowClockwiseRegular, PeopleTeamRegular } from "@fluentui/react-icons";
import type { AccessMeta, PermissionGrant } from "../../auth-types";
import { BUILT_IN_TEAMS } from "../../auth-permissions";
import { adminApi } from "../api";
import { useLoader } from "../hooks";
import { ErrorPanel, LoadingPanel, PageHeader, Panel } from "../components";
import { adminHref } from "../router";
import { AccessGrants } from "./AccessGrants";

interface AccessData {
  meta: AccessMeta;
  grants: PermissionGrant[];
}

const PRINCIPAL_NOTES: Record<string, string> = {
  "global-admin":
    "Implicitly has every permission at every scope. Membership is explicit (or automatic for configured Global Admin email addresses).",
  authenticated:
    "Automatically contains every signed-in user. Starts with no permissions; grant it privileges here or at container/form scope.",
  anonymous:
    "Represents visitors who are not signed in. Use it to grant anonymous form completion (forms.complete) or other public access.",
};

const useStyles = makeStyles({
  stack: {
    display: "flex",
    flexDirection: "column",
    rowGap: "16px",
  },
  principals: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
    gap: "12px",
  },
  principal: {
    display: "flex",
    flexDirection: "column",
    rowGap: "6px",
    padding: "14px",
    borderRadius: tokens.borderRadiusLarge,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground2,
  },
  principalHeader: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    flexWrap: "wrap",
  },
  mono: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground3,
  },
  note: {
    margin: 0,
    color: tokens.colorNeutralForeground2,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase300,
  },
  hint: {
    margin: 0,
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
  },
});

export function AdminAccess({ basePath }: { basePath: string }) {
  const styles = useStyles();
  const { data, loading, error, reload } = useLoader<AccessData>(
    () =>
      Promise.all([
        adminApi<AccessMeta>(basePath, "/access/meta"),
        adminApi<{ grants: PermissionGrant[] }>(basePath, "/permissions?scopeType=global&scopeId=global"),
      ]).then(([meta, permissions]) => ({ meta, grants: permissions.grants })),
    [basePath],
  );

  return (
    <div className="cf-admin-page">
      <PageHeader
        title="Permissions & access"
        description="Permissions come from the built-in Global Admin, All Authenticated Users and Anonymous Users principals, plus additive grants to users and teams at top level, container scope or form scope."
        actions={
          <Toolbar aria-label="Permissions actions">
            <ToolbarButton icon={<ArrowClockwiseRegular />} onClick={reload} disabled={loading}>
              Refresh
            </ToolbarButton>
            <Button
              as="a"
              href={adminHref(basePath, "/people")}
              appearance="primary"
              icon={<PeopleTeamRegular />}
            >
              People &amp; teams
            </Button>
          </Toolbar>
        }
      />
      {error ? <ErrorPanel message={error} onRetry={reload} /> : null}
      {loading && !data ? <LoadingPanel label="Loading permissions…" /> : null}

      <Panel
        title="Built-in principals"
        description="Global Admin always has full access. All Authenticated Users and Anonymous Users start with no privileges, so grant them only what they need."
      >
        <div className={styles.principals}>
          {BUILT_IN_TEAMS.map((team) => (
            <div key={team.id} className={styles.principal}>
              <div className={styles.principalHeader}>
                <Text weight="semibold">{team.name}</Text>
                <Badge appearance="tint" color={team.id === "global-admin" ? "danger" : "informative"} size="small">
                  built-in
                </Badge>
              </div>
              <div className={styles.mono}>{team.id}</div>
              <p className={styles.note}>{PRINCIPAL_NOTES[team.id]}</p>
            </div>
          ))}
        </div>
      </Panel>

      <Panel
        title="Top-level grants"
        description="Grants at top level apply across the whole host: every container, form and operation. For narrower access, grant permissions on a container or an individual form."
      >
        <div className={styles.stack}>
          {data ? (
            <AccessGrants
              basePath={basePath}
              scopeType="global"
              scopeId="global"
              grants={data.grants}
              meta={data.meta}
              onChanged={reload}
            />
          ) : null}
        </div>
      </Panel>
    </div>
  );
}
