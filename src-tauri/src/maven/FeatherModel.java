// Compiled against the selected Maven installation, loaded only for import.
// Maven has already built the effective models, settings and repository session.
// Stop before Maven can schedule *any* lifecycle or plugin execution.
package dev.feather;

import java.io.*;
import java.nio.file.*;
import java.util.*;
import javax.inject.Named;
import javax.inject.Singleton;
import org.apache.maven.AbstractMavenLifecycleParticipant;
import org.apache.maven.MavenExecutionException;
import org.apache.maven.execution.MavenSession;
import org.apache.maven.model.*;
import org.apache.maven.plugin.MavenPluginManager;
import org.apache.maven.plugin.version.*;
import org.apache.maven.project.*;
import org.codehaus.plexus.util.xml.Xpp3Dom;
import org.eclipse.aether.RepositorySystem;
import org.eclipse.aether.artifact.Artifact;
import org.eclipse.aether.artifact.DefaultArtifact;
import org.eclipse.aether.graph.DependencyNode;
import org.eclipse.aether.repository.RemoteRepository;
import org.eclipse.aether.resolution.ArtifactRequest;
import org.eclipse.aether.resolution.ArtifactResolutionException;

@Named("feather")
@Singleton
public final class FeatherModel extends AbstractMavenLifecycleParticipant {
    private MavenSession session;
    private final List<Object> problems = new ArrayList<>();
    private final Map<String,MavenProject> reactor = new LinkedHashMap<>();
    private final Set<String> watch = new LinkedHashSet<>();

    @Override public void afterProjectsRead(MavenSession session) throws MavenExecutionException {
        this.session = session;
        File output = new File(System.getenv("FEATHER_MODEL"));
        try {
            var req = session.getRequest();
            var modules = new ArrayList<>();
            for (var p : session.getAllProjects())
                reactor.put(p.getGroupId()+":"+p.getArtifactId()+":"+p.getVersion(), p);
            for (var p : reactor.values()) modules.add(module(p));
            var mirrors = new ArrayList<>();
            for (var mirror : req.getMirrors())
                mirrors.add(row("id", mirror.getId(), "of", mirror.getMirrorOf()));
            var proxies = new ArrayList<>();
            for (var proxy : req.getProxies()) if (proxy.isActive()) proxies.add(proxy.getProtocol());
            watch.add(req.getUserSettingsFile().getAbsolutePath());
            watch.add(req.getGlobalSettingsFile().getAbsolutePath());
            var model = row("modules", modules, "problems", problems, "watch", watch,
                "settings", req.getUserSettingsFile(), "globalSettings", req.getGlobalSettingsFile(),
                "repository", session.getRepositorySession().getLocalRepository().getBasedir(),
                "jdk", System.getProperty("java.home"), "home", System.getProperty("maven.home"),
                "mirrors", mirrors, "proxies", proxies);
            try (var writer = Files.newBufferedWriter(output.toPath())) { json(writer, model); }
        } catch (Exception e) {
            throw new MavenExecutionException("Feather import failed", e);
        }
        throw new MavenExecutionException("Feather model collected", output);
    }

    private Object module(MavenProject p) throws Exception {
        for (var parent = p.getParent(); parent != null; parent = parent.getParent())
            if (parent.getFile() != null) watch.add(parent.getFile().getCanonicalPath());
        var profiles = new LinkedHashSet<String>();
        var active = new LinkedHashSet<String>();
        for (var profile : session.getSettings().getProfiles()) profiles.add(profile.getId());
        for (var parent = p; parent != null; parent = parent.getParent()) {
            for (var profile : parent.getOriginalModel().getProfiles()) profiles.add(profile.getId());
            for (var profile : parent.getActiveProfiles()) active.add(profile.getId());
            for (var ids : parent.getInjectedProfileIds().values()) active.addAll(ids);
        }
        profiles.addAll(active);
        var children = new ArrayList<>();
        for (String name : p.getModules()) {
            File f = new File(p.getBasedir(), name);
            children.add((f.isDirectory() ? new File(f, "pom.xml") : f).getCanonicalPath());
        }
        var plugins = new ArrayList<>();
        String release = p.getProperties().getProperty("maven.compiler.release",
            p.getProperties().getProperty("maven.compiler.source", p.getProperties().getProperty("java.version", "")));
        for (var plugin : p.getBuildPlugins()) {
            if (plugin.getArtifactId().equals("maven-compiler-plugin") && plugin.getConfiguration() instanceof Xpp3Dom) {
                Xpp3Dom config = (Xpp3Dom) plugin.getConfiguration();
                for (String key : List.of("source", "release"))
                    if (config.getChild(key) != null) release = config.getChild(key).getValue();
            }
            var goals = new TreeSet<String>();
            try {
                var repos = p.getRemotePluginRepositories();
                if (plugin.getVersion() == null)
                    plugin.setVersion(session.getContainer().lookup(PluginVersionResolver.class)
                        .resolve(new DefaultPluginVersionRequest(plugin, session.getRepositorySession(), repos)).getVersion());
                var descriptor = session.getContainer().lookup(MavenPluginManager.class)
                    .getPluginDescriptor(plugin, repos, session.getRepositorySession());
                for (var mojo : descriptor.getMojos()) goals.add(mojo.getGoal());
            } catch (Exception failure) {
                if (plugin.getLocation("artifactId") != null)
                    problem(p, plugin, "plugin", plugin.getArtifactId());
            }
            plugins.add(row("id", plugin.getKey(), "version", plugin.getVersion(), "goals", goals));
        }
        var result = new ArrayList<>();
        var request = new DefaultDependencyResolutionRequest(p, session.getRepositorySession());
        // A clean reactor has no class files yet. Its source roots are supplied to javac instead.
        request.setResolutionFilter((node, parents) -> moduleFor(node.getArtifact()) == null);
        DependencyResolutionResult resolved;
        try {
            resolved = session.getContainer().lookup(ProjectDependenciesResolver.class).resolve(request);
        } catch (DependencyResolutionException incomplete) {
            resolved = incomplete.getResult();
        }
        if (resolved.getDependencyGraph() != null) {
            var seen = new LinkedHashSet<String>();
            for (var node : resolved.getDependencyGraph().getChildren()) {
                var a = node.getArtifact();
                var declared = p.getDependencies().stream().filter(d -> d.getArtifactId().equals(a.getArtifactId())
                    && d.getGroupId().equals(a.getGroupId())).findFirst().orElse(null);
                dependency(p, node, declared, result, seen, 0);
            }
        }
        for (var d : resolved.getUnresolvedDependencies()) {
            var a = d.getArtifact();
            if (moduleFor(a) == null && p.getDependencies().stream().noneMatch(dep -> dep.getArtifactId().equals(a.getArtifactId())))
                problem(p, null, "dependency", a.getArtifactId());
        }
        for (var d : p.getDependencies()) {
            if (resolved.getDependencyGraph() == null || resolved.getDependencyGraph().getChildren().stream()
                .noneMatch(n -> n.getArtifact().getArtifactId().equals(d.getArtifactId())
                    && n.getArtifact().getGroupId().equals(d.getGroupId())))
                problem(p, d, "dependency", d.getArtifactId());
        }
        return row("pom", p.getFile().getCanonicalPath(), "name", p.getName(), "id", p.getId(),
            "sources", p.getCompileSourceRoots(), "tests", p.getTestCompileSourceRoots(),
            "release", release != null && release.matches("(1[.])?[0-9]{1,3}") ? release : null, "children", children, "active", active, "profiles", profiles,
            "plugins", plugins, "dependencies", result, "repositories", repositories(p.getRemoteProjectRepositories()),
            "pluginRepositories", repositories(p.getRemotePluginRepositories()));
    }

    private MavenProject moduleFor(Artifact a) {
        return a == null ? null : reactor.get(a.getGroupId()+":"+a.getArtifactId()+":"+a.getVersion());
    }

    private void dependency(MavenProject p, DependencyNode node, Dependency declaration,
                            List<Object> result, Set<String> seen, int depth) throws Exception {
        Artifact a = node.getArtifact();
        if (a == null || !seen.add(a.toString())) return;
        var module = moduleFor(a);
        File file = a.getFile(), source = null;
        if (module == null && (file == null || !file.isFile())) {
            problem(p, declaration, "dependency", a.getArtifactId());
        } else if (module == null && "jar".equals(a.getExtension())) {
            String classifier = a.getClassifier().equals("tests") ? "test-sources" : "sources";
            var src = new DefaultArtifact(a.getGroupId(), a.getArtifactId(), classifier, "jar", a.getVersion());
            var request = new ArtifactRequest(src, p.getRemoteProjectRepositories(), "project");
            try {
                source = session.getContainer().lookup(RepositorySystem.class)
                    .resolveArtifact(session.getRepositorySession(), request).getArtifact().getFile();
            } catch (ArtifactResolutionException absent) {
                // Optional attachment. The binary is still usable.
            }
        }
        result.add(row("id", a.getGroupId()+":"+a.getArtifactId(), "version", a.getVersion(),
            "classifier", a.getClassifier(), "scope", node.getDependency().getScope(), "depth", depth,
            "module", module == null ? null : module.getFile().getCanonicalPath(), "binary", file, "source", source));
        for (var child : node.getChildren()) dependency(p, child, declaration, result, seen, depth+1);
    }

    private void problem(MavenProject p, InputLocationTracker owner, String kind, String id) {
        var loc = owner == null ? null : owner.getLocation("artifactId");
        String path = loc == null || loc.getSource() == null ? null : loc.getSource().getLocation();
        problems.add(row("pom", path == null ? p.getFile() : path, "line", loc == null ? 1 : loc.getLineNumber(),
            "column", loc == null ? 1 : loc.getColumnNumber(), "kind", kind, "id", id));
    }

    // Only repository identifiers cross the process boundary. No URLs, server credentials,
    // interpolated settings, mojo configuration, or free-form exception messages.
    private static List<Object> repositories(List<RemoteRepository> repositories) {
        var result = new ArrayList<>();
        for (var repo : repositories) {
            var original = new ArrayList<>();
            for (var mirror : repo.getMirroredRepositories()) original.add(mirror.getId());
            result.add(row("id", repo.getId(), "original", original));
        }
        return result;
    }

    private static Map<String,Object> row(Object... pairs) {
        Map<String,Object> map = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) map.put((String)pairs[i], pairs[i+1]);
        return map;
    }

    // The extension can depend only on the selected Maven distribution and the JDK.
    private static void json(Writer out, Object value) throws IOException {
        boolean first = true;
        if (value instanceof Map) {
            out.write('{');
            for (var e : ((Map<?,?>)value).entrySet()) {
                if (!first) out.write(',');
                json(out, e.getKey()); out.write(':'); json(out, e.getValue());
                first = false;
            }
            out.write('}');
        } else if (value instanceof Collection) {
            out.write('[');
            for (var item : (Collection<?>)value) {
                if (!first) out.write(',');
                json(out, item);
                first = false;
            }
            out.write(']');
        } else if (value == null || value instanceof Number) out.write(String.valueOf(value));
        else {
            out.write('"');
            for (char c : value.toString().toCharArray()) {
                if (c < 32) out.write(String.format("\\u%04x", (int)c));
                else {
                    if (c == '"' || c == '\\') out.write('\\');
                    out.write(c);
                }
            }
            out.write('"');
        }
    }
}
