// Skill names as Stack Overflow tags, shared by the campaign page (default
// query) and the server adapter (stack-overflow.ts). No network here.

/** Skill names as Stack Overflow tags ("React" -> "reactjs", "Spark" ->
 *  "apache-spark"). Unknown skills become their lower-case hyphenated form. */
const TAGS: Record<string, string> = {
  react: "reactjs", "react.js": "reactjs", reactjs: "reactjs", node: "node.js", nodejs: "node.js", "node.js": "node.js",
  spark: "apache-spark", "apache spark": "apache-spark", pyspark: "pyspark", kafka: "apache-kafka", "apache kafka": "apache-kafka",
  airflow: "airflow", "apache airflow": "airflow", vue: "vue.js", vuejs: "vue.js", "vue.js": "vue.js", angular: "angular",
  aws: "amazon-web-services", "amazon web services": "amazon-web-services", gcp: "google-cloud-platform",
  "google cloud": "google-cloud-platform", azure: "azure", postgres: "postgresql", postgresql: "postgresql",
  ".net": ".net", dotnet: ".net", "c#": "c#", csharp: "c#", "c++": "c++", golang: "go", go: "go", k8s: "kubernetes",
  kubernetes: "kubernetes", docker: "docker", terraform: "terraform", "spring boot": "spring-boot", spring: "spring",
  typescript: "typescript", javascript: "javascript", python: "python", java: "java", sql: "sql", "sql server": "sql-server",
  pandas: "pandas", "machine learning": "machine-learning", tensorflow: "tensorflow", pytorch: "pytorch", scala: "scala",
  rust: "rust", php: "php", symfony: "symfony", laravel: "laravel", django: "django", flask: "flask", "next.js": "next.js",
  nextjs: "next.js", graphql: "graphql", elasticsearch: "elasticsearch", mongodb: "mongodb", redis: "redis", sap: "sap",
  salesforce: "salesforce", "power bi": "powerbi", snowflake: "snowflake-cloud-data-platform", dbt: "dbt", databricks: "databricks",
};

export function stackOverflowTag(skill: string): string | null {
  const key = skill.trim().toLowerCase();
  if (!key) return null;
  const tag = TAGS[key] ?? key.replace(/\s+/g, "-");
  return /^[a-z0-9.#+-]{1,35}$/.test(tag) ? tag : null;
}

/** The tags a run searches: the brief's first required skills. */
export function stackOverflowQuery(requiredSkills: string[]): string {
  return [...new Set(requiredSkills.map(stackOverflowTag).filter((t): t is string => Boolean(t)))].slice(0, 3).join(" ");
}

/** Tags in a reviewed query ("python apache-spark", "python;spark"). */
export function tagsOf(query: string): string[] {
  return [...new Set(query.split(/[\s;,]+/).map((t) => t.trim().toLowerCase()).filter((t) => /^[a-z0-9.#+-]{1,35}$/.test(t)))].slice(0, 3);
}
