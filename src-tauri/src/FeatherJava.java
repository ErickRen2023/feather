// Launched by the selected JDK in source-file mode, from a private temporary directory.
// Only parse and attribute the in-memory editor snapshot. Never generate classes or run processors.
import com.sun.source.tree.*;
import com.sun.source.util.*;
import java.io.*;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.regex.*;
import java.util.zip.*;
import javax.lang.model.element.*;
import javax.lang.model.type.TypeKind;
import javax.tools.*;
import javax.xml.parsers.DocumentBuilderFactory;
import org.w3c.dom.Node;

class FeatherJava {
    private static final JavaCompiler COMPILER = ToolProvider.getSystemJavaCompiler();
    private static final List<String> OPTIONS = List.of("-proc:none", "-implicit:none", "-Xlint:none");
    private static final int MAX_SOURCE = 5 * 1024 * 1024;

    static String read(DataInputStream input) throws IOException {
        return new String(input.readNBytes(input.readInt()), StandardCharsets.UTF_8);
    }

    static void write(DataOutputStream output, String value) throws IOException {
        byte[] bytes = value.getBytes(StandardCharsets.UTF_8);
        output.writeInt(bytes.length);
        output.write(bytes);
    }

    // SourceVersion includes releases no longer supported by --release. Probe the
    // compiler once per JVM without compiling any project code or parsing CLI text.
    static void sendReleases(DataOutputStream output) throws IOException {
        List<Integer> releases = new ArrayList<>();
        for (int n = Runtime.version().feature(); n >= 6; n--) {
            try (StandardJavaFileManager files = COMPILER.getStandardFileManager(null, null, StandardCharsets.UTF_8)) {
                COMPILER.getTask(Writer.nullWriter(), files, null,
                        List.of("-proc:none", "--release", Integer.toString(n)), null, List.of());
                releases.add(n);
            } catch (IllegalArgumentException unsupported) {
                // This compiler cannot target that platform.
            }
        }
        output.writeInt(releases.size());
        for (int n : releases) output.writeInt(n);
        output.flush();
    }

    public static void main(String[] args) throws IOException {
        DataInputStream input = new DataInputStream(new BufferedInputStream(System.in));
        DataOutputStream output = new DataOutputStream(System.out);
        sendReleases(output);
        while (true) {
            int pos;
            try {
                pos = input.readInt();
            } catch (EOFException eof) {
                return;
            }
            int release = input.readInt();
            Locale locale = Locale.forLanguageTag(read(input));
            String root = read(input), path = read(input), text = read(input);
            ByteArrayOutputStream response = new ByteArrayOutputStream();
            try {
                analyze(root, path, text, pos, release, locale, new DataOutputStream(response));
                response.writeTo(output);
            } catch (Exception | StackOverflowError e) {
                output.writeInt(-1);
                write(output, e.toString());
            }
            output.flush();
        }
    }

    static JavaFileObject source(String name, String text) throws Exception {
        URI uri = new URI("mem", null, "/" + name, null);
        return new SimpleJavaFileObject(uri, JavaFileObject.Kind.SOURCE) {
            @Override public CharSequence getCharContent(boolean ignore) { return text; }
        };
    }

    static void analyze(String root, String path, String text, int pos, int release, Locale locale, DataOutputStream out) throws Exception {
        JavaFileObject file = source(path, text);
        List<Diagnostic<? extends JavaFileObject>> issues = new ArrayList<>();
        DiagnosticListener<JavaFileObject> listener = d -> {
            if (d.getKind() == Diagnostic.Kind.ERROR && file.equals(d.getSource()) && issues.size() < 100)
                issues.add(d);
        };
        try (StandardJavaFileManager files = COMPILER.getStandardFileManager(listener, null, StandardCharsets.UTF_8)) {
            Project project = new Project(root, path);
            files.setLocationFromPaths(StandardLocation.CLASS_PATH, project.binaries);
            files.setLocationFromPaths(StandardLocation.SOURCE_PATH, project.sources);
            List<String> options = new ArrayList<>(OPTIONS);
            if (release != 0) options.addAll(List.of("--release", Integer.toString(release)));
            JavacTask task = (JavacTask) COMPILER.getTask(Writer.nullWriter(), files, listener, options, null, List.of(file));
            CompilationUnitTree unit = task.parse().iterator().next();
            task.analyze();
            out.writeInt(issues.size());
            for (Diagnostic<?> d : issues) {
                int start = (int) Math.max(0, Math.min(d.getStartPosition(), text.length() - 1));
                int end = (int) Math.min(text.length(), Math.max(start + 1, d.getEndPosition()));
                out.writeInt(start);
                out.writeInt(end);
                write(out, d.getMessage(locale));
            }
            if (pos >= 0) {
                Trees trees = Trees.instance(task);
                AtCursor finder = new AtCursor(trees, unit, pos);
                finder.scan(unit, null);
                Element hit = finder.hit;
                if (hit != null && hit.asType().getKind() != TypeKind.ERROR && trees.getPath(hit) == null
                        && (hit instanceof TypeElement || hit.getEnclosingElement() instanceof TypeElement)) {
                    if (external(task, project, hit, release, out)) return;
                }
            }
            write(out, "");
        }
    }

    // Resolve the actual compiler symbol, including implicit java.lang, qualified imports,
    // generic type arguments and members. The project index handles local declarations.
    static class AtCursor extends TreePathScanner<Void, Void> {
        final Trees trees;
        final CompilationUnitTree unit;
        final int pos;
        Element hit;

        AtCursor(Trees trees, CompilationUnitTree unit, int pos) {
            this.trees = trees;
            this.unit = unit;
            this.pos = pos;
        }
        void check(Tree node, Name name) {
            long end = trees.getSourcePositions().getEndPosition(unit, node);
            if (end - name.length() <= pos && pos <= end) hit = trees.getElement(getCurrentPath());
        }
        @Override public Void visitIdentifier(IdentifierTree node, Void p) {
            check(node, node.getName());
            return null;
        }
        @Override public Void visitMemberSelect(MemberSelectTree node, Void p) {
            check(node, node.getIdentifier());
            return super.visitMemberSelect(node, p);
        }
    }

    static boolean external(JavacTask task, Project project, Element hit, int release, DataOutputStream out) throws Exception {
        TypeElement owner = (TypeElement) (hit instanceof TypeElement ? hit : hit.getEnclosingElement());
        TypeElement top = owner;
        while (top.getEnclosingElement() instanceof TypeElement) top = (TypeElement) top.getEnclosingElement();
        String entry = top.getQualifiedName().toString().replace('.', '/');
        ModuleElement module = task.getElements().getModuleOf(top);
        String archive = null, text = null;
        String moduleName = module == null || module.isUnnamed() ? null : module.getQualifiedName().toString();
        // --release 7/8 exposes pre-module symbols, but the installed sources are modular.
        if (moduleName == null && release > 0 && release < 9) {
            String pkg = task.getElements().getPackageOf(top).getQualifiedName().toString();
            for (Module candidate : ModuleLayer.boot().modules()) {
                if (!candidate.getPackages().contains(pkg)) continue;
                try (InputStream resource = candidate.getResourceAsStream(entry + ".class")) {
                    if (resource == null) continue;
                    moduleName = candidate.getName();
                    break;
                }
            }
        }
        if (moduleName != null) {
            Path home = Path.of(System.getProperty("java.home"));
            String relative = moduleName + "/" + entry + ".java";
            archive = "jdk:/" + moduleName;
            for (String name : List.of("lib/src.zip", "src.zip")) {
                text = fromZip(home.resolve(name), relative);
                if (text != null) break;
            }
        } else {
            for (Path jar : project.binaries) {
                if (!Files.isRegularFile(jar)) continue;
                try (ZipFile zip = new ZipFile(jar.toFile())) {
                    if (zip.getEntry(entry + ".class") == null) continue;
                } catch (IOException ignored) {
                    continue;
                }
                archive = "jar:/" + jar.getFileName();
                Path sources = project.sourceJars.get(jar);
                if (sources != null) text = fromZip(sources, entry + ".java");
                break;
            }
        }
        if (archive == null) return false;
        String name = hit.getSimpleName().toString();
        if (hit.getKind() == ElementKind.CONSTRUCTOR) name = owner.getSimpleName().toString();
        String path = archive + "/" + entry + ".java";
        int offset;
        if (text == null) {
            // No attached sources. Show declarations from the class file, not invented bodies.
            StringBuilder api = new StringBuilder("// Binary API · ").append(owner.getQualifiedName()).append('\n');
            String header = owner.getKind().isInterface() ? "interface " : "class ";
            api.append(header);
            offset = api.length();
            api.append(owner.getSimpleName()).append(" {\n");
            for (Element member : owner.getEnclosedElements()) {
                if (member.getModifiers().contains(Modifier.PRIVATE) && member != hit) continue;
                if (!(member instanceof ExecutableElement || member instanceof VariableElement)) continue;
                api.append("    ");
                for (Modifier modifier : member.getModifiers()) api.append(modifier).append(' ');
                if (member.getKind() == ElementKind.METHOD)
                    api.append(((ExecutableElement) member).getReturnType()).append(' ');
                if (member instanceof VariableElement) api.append(member.asType()).append(' ');
                if (member.equals(hit)) offset = api.length();
                api.append(member).append(";\n");
            }
            text = api.append("}\n").toString();
            path = "api:/" + path.substring(path.indexOf('/') + 1);
        } else {
            text = text.replace("\r\n", "\n").replace('\r', '\n');
            offset = declaration(text, top.getSimpleName() + ".java", owner, hit, name);
        }
        if (offset < 0 || !text.startsWith(name, offset)) {
            name = owner.getSimpleName().toString();
            offset = Math.max(0, text.indexOf(name));
        }
        write(out, path);
        write(out, text);
        out.writeInt(offset);
        out.writeInt(Math.min(text.length(), offset + name.length()));
        return true;
    }

    static String fromZip(Path file, String name) {
        try (ZipFile zip = new ZipFile(file.toFile())) {
            ZipEntry entry = zip.getEntry(name);
            if (entry == null || entry.getSize() > MAX_SOURCE) return null;
            try (InputStream in = zip.getInputStream(entry)) {
                byte[] bytes = in.readNBytes(MAX_SOURCE + 1);
                if (bytes.length <= MAX_SOURCE) return new String(bytes, StandardCharsets.UTF_8);
            }
        } catch (IOException ignored) {
            // A missing or unreadable source archive falls back to the binary API.
        }
        return null;
    }

    static int declaration(String text, String file, TypeElement owner, Element hit, String name) throws Exception {
        // Restrict name matching to declaration spans, never a Javadoc example or a call site.
        try (StandardJavaFileManager files = COMPILER.getStandardFileManager(null, null, null)) {
            JavacTask parser = (JavacTask) COMPILER.getTask(Writer.nullWriter(), files, null, OPTIONS, null,
                    List.of(source(file, text)));
            CompilationUnitTree unit = parser.parse().iterator().next();
            SourcePositions positions = Trees.instance(parser).getSourcePositions();
            class Finder extends TreeScanner<Void, Void> {
                int result = -1;
                int best = -1;
                @Override public Void visitClass(ClassTree type, Void p) {
                    if (!type.getSimpleName().contentEquals(owner.getSimpleName())) return super.visitClass(type, p);
                    if (hit instanceof TypeElement) {
                        match(type, "\\b(?:class|interface|enum|record)\\s+(" + Pattern.quote(name) + ")\\b", 1);
                    } else {
                        for (Tree member : type.getMembers()) {
                            if (member instanceof MethodTree && hit instanceof ExecutableElement) {
                                MethodTree method = (MethodTree) member;
                                ExecutableElement symbol = (ExecutableElement) hit;
                                if (!method.getName().contentEquals(symbol.getSimpleName()) ||
                                        method.getParameters().size() != symbol.getParameters().size()) continue;
                                int score = 1;
                                for (int i = 0; i < method.getParameters().size(); i++) {
                                    String parameter = method.getParameters().get(i).getType().toString();
                                    if (symbol.getParameters().get(i).asType().toString().endsWith(parameter)) score++;
                                }
                                match(member, "\\b(" + Pattern.quote(name) + ")\\s*\\(", score);
                            } else if (member instanceof VariableTree &&
                                    ((VariableTree) member).getName().contentEquals(name)) {
                                match(member, "\\b(" + Pattern.quote(name) + ")\\b", 1);
                            }
                        }
                    }
                    return null;
                }
                void match(Tree tree, String pattern, int score) {
                    int start = (int) positions.getStartPosition(unit, tree);
                    int end = (int) positions.getEndPosition(unit, tree);
                    if (score <= best || start < 0 || end <= start) return;
                    Matcher m = Pattern.compile(pattern).matcher(text).region(start, end);
                    if (m.find()) {
                        result = m.start(1);
                        best = score;
                    }
                }
            }
            Finder finder = new Finder();
            finder.scan(unit, null);
            return finder.result;
        }
    }

    // Resolve local files only. Never execute build scripts or fetch dependencies.
    static class Project {
        final Set<Path> sources = new LinkedHashSet<>();
        final Set<Path> binaries = new LinkedHashSet<>();
        final Map<Path, Path> sourceJars = new HashMap<>();
        final Path home = Path.of(System.getProperty("user.home"));
        final Path gradle = Path.of(System.getenv().getOrDefault("GRADLE_USER_HOME", home.resolve(".gradle").toString()),
                "caches/modules-2/files-2.1");

        Project(String root, String file) throws IOException {
            if (root.isEmpty()) return; // Single-file and example projects have no folder access.
            Path base = Path.of(root);
            Path folder = base.resolve(file).normalize().getParent();
            while (folder != null && folder.startsWith(base)) {
                if (folder.equals(base) || Files.isRegularFile(folder.resolve("pom.xml"))
                        || Files.isRegularFile(folder.resolve("build.gradle"))
                        || Files.isRegularFile(folder.resolve("build.gradle.kts"))) {
                    for (String name : List.of("src/main/java", "src/test/java", "src", "")) {
                        Path src = folder.resolve(name);
                        if (Files.isDirectory(src) && src.toRealPath().startsWith(base)) sources.add(src);
                    }
                    for (String name : List.of("lib", "libs")) {
                        Path libs = folder.resolve(name);
                        if (!Files.isDirectory(libs) || !libs.toRealPath().startsWith(base)) continue;
                        try (DirectoryStream<Path> jars = Files.newDirectoryStream(libs, "*.jar")) {
                            for (Path jar : jars) addJar(jar);
                        }
                    }
                    for (String name : List.of("pom.xml", "build.gradle", "build.gradle.kts")) {
                        Path build = folder.resolve(name);
                        if (!Files.isRegularFile(build, LinkOption.NOFOLLOW_LINKS) || Files.size(build) > 1048576) continue;
                        try {
                            if (name.equals("pom.xml")) maven(build);
                            else gradle(Files.readString(build));
                        } catch (Exception ignored) {
                            // A partially edited manifest must not prevent standalone diagnostics.
                        }
                    }
                }
                folder = folder.getParent();
            }
        }

        void addJar(Path jar) {
            String file = jar.getFileName().toString();
            if (!Files.isRegularFile(jar, LinkOption.NOFOLLOW_LINKS) || binaries.size() >= 256
                    || file.endsWith("-sources.jar") || file.endsWith("-javadoc.jar")) return;
            binaries.add(jar);
            Path src = jar.resolveSibling(file.substring(0, file.length() - 4) + "-sources.jar");
            if (Files.isRegularFile(src, LinkOption.NOFOLLOW_LINKS)) sourceJars.put(jar, src);
        }

        static String child(Node node, String name) {
            for (Node item = node.getFirstChild(); item != null; item = item.getNextSibling()) {
                if (item.getNodeName().equals(name)) return item.getTextContent().trim();
            }
            return "";
        }
        void maven(Path file) throws Exception {
            DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
            factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
            factory.setAttribute(javax.xml.XMLConstants.ACCESS_EXTERNAL_DTD, "");
            factory.setAttribute(javax.xml.XMLConstants.ACCESS_EXTERNAL_SCHEMA, "");
            var doc = factory.newDocumentBuilder().parse(file.toFile());
            var properties = doc.getElementsByTagName("properties").item(0);
            var deps = doc.getElementsByTagName("dependency");
            for (int i = 0; i < deps.getLength(); i++) {
                Node d = deps.item(i);
                String version = child(d, "version");
                if (properties != null && version.startsWith("${") && version.endsWith("}"))
                    version = child(properties, version.substring(2, version.length() - 1));
                coordinate(child(d, "groupId"), child(d, "artifactId"), version);
            }
        }
        void gradle(String text) throws IOException {
            Matcher m = Pattern.compile("[\"']([\\w.-]+):([\\w.-]+):([\\w.+-]+)[\"']").matcher(text);
            while (m.find()) coordinate(m.group(1), m.group(2), m.group(3));
        }
        void coordinate(String group, String artifact, String version) throws IOException {
            if (!group.matches("[\\w-]+(?:\\.[\\w-]+)*") || !artifact.matches("[\\w-][\\w.-]*")
                    || !version.matches("[\\w-][\\w.+-]*")) return;
            String file = artifact + "-" + version;
            addJar(home.resolve(".m2/repository").resolve(group.replace('.', '/')).resolve(artifact)
                    .resolve(version).resolve(file + ".jar"));
            Path cache = gradle.resolve(group).resolve(artifact).resolve(version);
            if (!Files.isDirectory(cache)) return;
            Path jar = null, src = null;
            try (DirectoryStream<Path> hashes = Files.newDirectoryStream(cache)) {
                for (Path hash : hashes) {
                    if (Files.isRegularFile(hash.resolve(file + ".jar"))) jar = hash.resolve(file + ".jar");
                    if (Files.isRegularFile(hash.resolve(file + "-sources.jar"))) src = hash.resolve(file + "-sources.jar");
                }
            }
            if (jar != null) {
                addJar(jar);
                if (src != null) sourceJars.put(jar, src);
            }
        }
    }
}
