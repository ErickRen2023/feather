import java.io.*;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.jar.*;
import java.util.concurrent.TimeUnit;
import java.util.zip.ZipFile;

// An archive is selected only from the analysis classpath or this JVM's module
// image. Virtual editor paths must never become arbitrary local file reads.
final class FeatherLibraries {
    static final Path HOME = Path.of(System.getProperty("java.home"));
    static final Path MODULES = FileSystems.getFileSystem(URI.create("jrt:/")).getPath("/modules");
    private final FeatherJava.Project project;
    private final String cfr;
    private final String scope;
    private final boolean browsing;
    private final Map<String,Path> archives = new LinkedHashMap<>();

    FeatherLibraries(FeatherJava.Project project, String cfr, boolean browsing) {
        this.project = project;
        this.cfr = cfr;
        this.browsing = browsing;
        // Two modules may use different JDKs or resolve different versions of
        // the same transitive library. Keep their read-only buffers distinct.
        String key = HOME + "|" + project.binaries + "|" + project.sources;
        scope = UUID.nameUUIDFromBytes(key.getBytes(StandardCharsets.UTF_8)).toString();
        for (Path jar : project.binaries) archives.put(prefix(jar), jar);
    }

    private String prefix(Path file) {
        return "jar:/" + UUID.nameUUIDFromBytes((scope + file).getBytes(StandardCharsets.UTF_8))
                + "/" + file.getFileName() + "/";
    }
    private static class Entry {
        String path, label;
        boolean folder, sources;
        Entry(String path, String label, boolean folder, boolean sources) {
            this.path = path;
            this.label = label;
            this.folder = folder;
            this.sources = sources;
        }
        void send(DataOutputStream output) throws IOException {
            FeatherJava.write(output, path);
            FeatherJava.write(output, label);
            output.writeInt(folder ? 1 : 0);
            output.writeInt(sources ? 1 : 0);
        }
    }

    static class Source {
        String path, text;
        Source(String path, String text) {
            this.path = path;
            this.text = text.replace("\r\n", "\n").replace('\r','\n');
        }
    }

    void browse(int operation, String path, DataOutputStream out) throws Exception {
        out.writeInt(0);
        var entries = new ArrayList<Entry>();
        if (operation == -5) {
            kotlinSources(path, entries);
        } else if (operation == -2) {
            entries.add(new Entry("jdk:/", "JDK " + System.getProperty("java.version"), true,
                    Files.exists(HOME.resolve("lib/src.zip")) || Files.exists(HOME.resolve("src.zip"))));
            archives.forEach((id, jar) -> entries.add(new Entry(id,
                    project.labels.getOrDefault(jar, jar.getFileName().toString()), true, project.sourceJars.containsKey(jar))));
        } else if (path.startsWith("jdk:/") && !path.contains("..") && !path.contains("\\") && !path.startsWith("jdk://")) {
            String name = path.substring(5);
            Path file = MODULES.resolve(name).normalize();
            if (file.startsWith(MODULES) && operation == -3 && Files.isDirectory(file)) {
                try (var stream = Files.list(file)) {
                    stream.forEach(child -> child(entries, path, child.getFileName().toString(), Files.isDirectory(child)));
                }
            } else if (file.startsWith(MODULES) && operation == -4 && name.endsWith(".class")) {
                int split = name.indexOf('/');
                if (split > 0 && show(jdk(name.substring(0, split), name.substring(split+1, name.length()-6)), name, out)) return;
            }
        } else {
            for (var e : archives.entrySet()) {
                if (!path.startsWith(e.getKey())) continue;
                String name = path.substring(e.getKey().length());
                Path source = project.sourceJars.get(e.getValue());
                if (operation == -4 && source != null && name.endsWith(".kt") && !name.contains("..")) {
                    String text = FeatherJava.fromZip(source, name);
                    if (text != null) {
                        FeatherJava.write(out, path);
                        FeatherJava.write(out, new Source(path, text).text);
                        out.writeInt(0);
                        out.writeInt(0);
                        out.writeInt(0);
                        return;
                    }
                } else if (operation == -4 && name.endsWith(".class")) {
                    if (show(jar(e.getValue(), name.substring(0, name.length()-6)), name, out)) return;
                } else if (operation == -3) {
                    // Some JARs omit the directory entries.
                    Set<String> seen = new HashSet<>();
                    try (JarFile jar = open(e.getValue())) {
                        jar.versionedStream().map(JarEntry::getName)
                            .filter(key -> key.startsWith(name) && key.endsWith(".class") && !key.startsWith("META-INF/"))
                            .forEach(key -> {
                                String rest = key.substring(name.length());
                                int slash = rest.indexOf('/');
                                String leaf = slash < 0 ? rest : rest.substring(0, slash);
                                if (seen.add(leaf)) child(entries, path, leaf, slash >= 0);
                            });
                    }
                    if (source != null) {
                        try (JarFile jar = open(source)) {
                            jar.stream().map(JarEntry::getName)
                                .filter(key -> key.startsWith(name) && key.endsWith(".kt") && !key.contains(".."))
                                .limit(10000).forEach(key -> {
                                    String rest = key.substring(name.length());
                                    int slash = rest.indexOf('/');
                                    String leaf = slash < 0 ? rest : rest.substring(0, slash);
                                    if (seen.add(leaf)) entries.add(new Entry(path + leaf + (slash >= 0 ? "/" : ""), leaf, slash >= 0, true));
                                });
                        } catch (IOException ignored) { /* Keep the binary tree accessible. */ }
                    }
                }
                break;
            }
        }
        FeatherJava.write(out, "");
        entries.sort(Comparator.comparing((Entry e) -> !e.folder).thenComparing(e -> e.label));
        out.writeInt(entries.size());
        for (Entry entry : entries) entry.send(out);
    }

    // Candidate retrieval only. The worker binds the parsed declarations to
    // the originating package/import and keeps overloads as separate choices.
    private void kotlinSources(String query, List<Entry> entries) throws IOException {
        if (query.length() > 300 || !query.matches("[\\w]+(?:\\.[\\w]+)*")) return;
        String type = query.replace('.', '/') + ".class";
        if (query.startsWith("java.") || query.startsWith("javax.")) {
            try (var modules = Files.list(MODULES)) {
                for (Path m : (Iterable<Path>) modules::iterator) if (Files.isRegularFile(m.resolve(type)))
                    entries.add(new Entry("jdk:/" + m.getFileName() + "/" + type, query, false, true));
            }
            return;
        }
        String name = query.substring(query.lastIndexOf('.')+1);
        var declaration = java.util.regex.Pattern.compile(
                "\\b(?:fun|class|interface|object|typealias)\\s+(?:<[^>\\n]*>\\s*)?" + name + "\\b");
        int files = 0;
        long bytes = 0;
        for (var e : archives.entrySet()) {
            Path sources = project.sourceJars.get(e.getValue());
            if (query.indexOf('.') < 0 && !e.getValue().getFileName().toString().startsWith("kotlin-stdlib")) continue;
            if (query.indexOf('.') >= 0) try (JarFile jar = open(e.getValue())) {
                if (jar.getEntry(type) != null && (sources == null || FeatherJava.fromZip(sources, query.replace('.', '/')+".java") != null))
                    entries.add(new Entry(e.getKey()+type,query,false,sources!=null));
            } catch (IOException ignored) {}
            if (sources == null) continue;
            try (JarFile jar = open(sources)) {
                var it = jar.entries();
                while (it.hasMoreElements()) {
                    var file = it.nextElement();
                    String key = file.getName();
                    if (!key.endsWith(".kt") || key.contains("..") || file.getSize()<0 || file.getSize()>512*1024) continue;
                    bytes += file.getSize();
                    if (bytes > 12*1024*1024 || ++files>3000 || entries.size()>=12) return;
                    try (var in = jar.getInputStream(file)) {
                        String body = new String(in.readNBytes((int)file.getSize()), StandardCharsets.UTF_8);
                        if (body.contains(name) && declaration.matcher(body).find())
                            entries.add(new Entry(e.getKey()+key,key,false,true));
                    }
                }
            } catch (IOException ignored) { /* Optional source attachment. */ }
        }
    }

    private boolean show(Source s, String entry, DataOutputStream out) throws Exception {
        if (s == null) return false;
        FeatherJava.write(out, s.path);
        FeatherJava.write(out, s.text);
        String name = entry.substring(Math.max(entry.lastIndexOf('/'),entry.lastIndexOf('$'))+1,entry.length()-6);
        int offset = FeatherJava.classOffset(s.text,name);
        out.writeInt(Math.max(0,offset));
        out.writeInt(offset<0 ? 0 : offset + name.length());
        out.writeInt(0);
        return true;
    }

    private static void child(List<Entry> entries, String prefix, String name, boolean folder) {
        if (!folder && (!name.endsWith(".class") || name.equals("module-info.class"))) return;
        entries.add(new Entry(prefix + name + (folder ? "/" : ""), name, folder, false));
    }

    private static JarFile open(Path path) throws IOException {
        return new JarFile(path.toFile(), false, ZipFile.OPEN_READ, Runtime.version());
    }

    Source find(String module, String entry) throws Exception {
        if (module != null) return jdk(module, entry);
        for (Path file : archives.values()) {
            try {
                Source source = jar(file, entry);
                if (source != null) return source;
            } catch (IOException ignored) { /* unreadable classpath entry */ }
        }
        return null;
    }

    private Source jdk(String module, String entry) throws Exception {
        String file = module + "/" + top(entry) + ".java";
        for (String zip : List.of("lib/src.zip", "src.zip")) {
            String text = FeatherJava.fromZip(HOME.resolve(zip), file);
            if (text != null) return new Source("jdk:/" + scope + "/" + file, text);
        }
        Path binary = MODULES.resolve(module + "/" + entry + ".class");
        if (!Files.isRegularFile(binary)) return null;
        try (var in = Files.newInputStream(binary)) {
            return binary(scope + "/" + module + "/" + entry, in);
        }
    }

    private Source jar(Path jar, String entry) throws Exception {
        try (JarFile zip = open(jar)) {
            var type = zip.getJarEntry(entry + ".class");
            if (type == null) return null;
            String file = top(entry) + ".java";
            Path sources = project.sourceJars.get(jar);
            if (sources != null) {
                String text = FeatherJava.fromZip(sources, file);
                // Lombok publishes its annotation API inside src/core.
                if (text == null && file.startsWith("lombok/"))
                    text = FeatherJava.fromZip(sources, "src/core/" + file);
                if (text != null) return new Source(prefix(jar) + file, text);
            }
            try (var in = zip.getInputStream(type)) {
                return binary(prefix(jar).substring(5) + entry, in);
            }
        }
    }

    private static String top(String name) {
        int nested = name.indexOf('$', name.lastIndexOf('/') + 1);
        return nested == -1 ? name : name.substring(0, nested);
    }

    private Source binary(String id, InputStream in) throws Exception {
        String file = id + ".java";
        if (browsing || !cfr.isEmpty()) {
            byte[] bytes = in.readNBytes(FeatherJava.MAX_SOURCE + 1);
            if (bytes.length <= FeatherJava.MAX_SOURCE) {
                Path cls = Files.createTempFile(Path.of("."), "class-", ".class");
                Path output = Files.createTempFile(Path.of("."), "source-", ".java");
                Process process = null;
                try {
                    Files.write(cls, bytes);
                    if (!cfr.isEmpty()) {
                        process = new ProcessBuilder(HOME.resolve("bin/java").toString(), "-Xmx192m",
                                "-jar", cfr, cls.toString(), "--silent", "true")
                                .redirectError(ProcessBuilder.Redirect.DISCARD).redirectOutput(output.toFile()).start();
                        if (process.waitFor(10, TimeUnit.SECONDS) && process.exitValue() == 0
                                && Files.size(output) > 0 && Files.size(output) <= FeatherJava.MAX_SOURCE)
                            return new Source("decompiled:/" + file, Files.readString(output));
                    }
                    // The browser has no javac symbol to render when offline
                    // before the first CFR download. Ask this JDK for the API.
                    if (browsing) {
                        var javap = java.util.spi.ToolProvider.findFirst("javap");
                        var api = new StringWriter();
                        if (javap.isPresent() && javap.get().run(new PrintWriter(api),
                                new PrintWriter(Writer.nullWriter()), "-p", cls.toString()) == 0)
                            return new Source("api:/" + file, api.toString());
                    }
                } finally {
                    if (process != null && process.isAlive()) process.destroyForcibly();
                    Files.deleteIfExists(cls);
                    Files.deleteIfExists(output);
                }
            }
        }
        // Symbol navigation renders the binary API from the resolved element.
        return new Source("api:/" + file, "");
    }
}
