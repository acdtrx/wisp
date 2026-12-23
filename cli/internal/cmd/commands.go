package cmd

import (
	"context"
	"strings"
)

// command is one command of the CLI, with all its help: the help is what an
// agent learns the CLI from, so no command, flag or argument exists outside
// it (docs/specs/CLI.md, Commands).
type command struct {
	Path    string // "login", "containers list"
	Usage   string // the arguments, as the usage line shows them
	MinArgs int
	MaxArgs int // -1: no limit
	Summary string
	About   string
	Flags   []flagDef
	// TakesCommand: what follows `--` is the command a container runs, not
	// arguments of this one.
	TakesCommand bool
	// Section is the heading a one-word command is listed under (group);
	// "" for the CLI's own commands.
	Section string
	Example string
	run     func(ctx context.Context, c *call) error
}

// flagDef is one flag of a command: a switch when Value is empty, else a
// flag that takes the value Value names.
type flagDef struct {
	Name   string
	Value  string
	Usage  string
	Repeat bool // may be given more than once
}

var jsonFlag = flagDef{Name: "json", Usage: "Print the API's JSON instead of text, unchanged."}

// jobJSONFlag is --json on a command that starts a job.
var jobJSONFlag = flagDef{Name: "json", Usage: "Print the API's JSON instead of text, unchanged: the job's result, or with --no-wait the job's ack."}

func (c *command) flag(name string) *flagDef {
	for i := range c.Flags {
		if c.Flags[i].Name == name {
			return &c.Flags[i]
		}
	}
	return nil
}

func (c *command) argsWanted() string {
	switch {
	case c.MaxArgs == 0:
		return "no arguments"
	case c.Usage == "":
		return "no arguments"
	default:
		return c.Usage
	}
}

// group is a heading of the overview: for a word like `containers`, the
// commands under it; else the one-word commands whose Section names it.
type group struct {
	Word    string // the word of `wisp <word> <command>`, or "" for one-word commands
	Section string // for one-word commands: the Section of those under it
	Title   string
}

var groups = []group{
	{Title: "The CLI itself"},
	{Section: "host", Title: "The whole host (start here)"},
	{Word: "containers", Title: "Containers"},
	{Word: "images", Title: "Images"},
	{Word: "runners", Title: "Runners"},
	{Word: "vms", Title: "VMs"},
	{Word: "host", Title: "The host"},
	{Word: "jobs", Title: "Jobs"},
}

func isGroup(word string) bool {
	for _, g := range groups {
		if g.Word != "" && g.Word == word {
			return true
		}
	}
	return false
}

func groupOf(c *command) string {
	if word, _, found := strings.Cut(c.Path, " "); found {
		return word
	}
	return ""
}

// has says whether c is listed under g.
func (g group) has(c *command) bool {
	if g.Word != "" {
		return groupOf(c) == g.Word
	}
	return groupOf(c) == "" && c.Section == g.Section
}

func groupCommands(word string) []string {
	var names []string
	for _, c := range commandTable() {
		if groupOf(c) == word {
			names = append(names, strings.TrimPrefix(c.Path, word+" "))
		}
	}
	return names
}

func findCommand(path string) *command {
	for _, c := range commandTable() {
		if c.Path == path {
			return c
		}
	}
	return nil
}

// commandTable is every command, in the order the overview lists them.
func commandTable() []*command {
	return []*command{
		{
			Path: "login", Usage: "<url>", MinArgs: 1, MaxArgs: 1,
			Summary: "Sign in to a Wisp with an API token, as a profile",
			About: "Saves a profile: the Wisp's address and an API token, made in the Wisp's page under\n" +
				"Host → App Config → API tokens. The token is asked for with the typing hidden, or read\n" +
				"from standard input when that is not a terminal; it is never an argument. The address\n" +
				"and the token are checked against the Wisp before anything is saved.\n\n" +
				"Without --profile the profile is named \"default\". The first profile saved becomes the\n" +
				"default one. Logging in again under a name replaces that profile.",
			Example: "wisp login http://wisp.local:8080\n" +
				"wisp --profile lab login https://wisp.lab.example.com\n" +
				"printf '%s\\n' \"$TOKEN\" | wisp login http://wisp.local:8080",
			run: runLogin,
		},
		{
			Path: "logout", MaxArgs: 0,
			Summary: "Remove a profile",
			About: "Removes the profile named by --profile, or else the default one. The token stays valid\n" +
				"on the Wisp until it is revoked there.",
			Example: "wisp --profile lab logout",
			run:     runLogout,
		},
		{
			Path: "profiles", MaxArgs: 0,
			Summary: "List the profiles",
			About:   "Lists each profile: its name, its Wisp's address, its token's scope, and which is the\ndefault. Never a token.",
			Example: "wisp profiles",
			run:     runProfiles,
		},
		{
			Path: "default", MaxArgs: 0,
			Summary: "Make a profile the default one",
			About:   "Makes the profile named by --profile the one commands use when no --profile is given\nand WISP_URL and WISP_TOKEN are not set.",
			Example: "wisp --profile lab default",
			run:     runDefault,
		},
		{
			Path: "version", MaxArgs: 0,
			Summary: "Print the CLI's version and the Wisp's",
			About:   "Prints this CLI's version, then the version of the Wisp it talks to. The two must be the\nsame: \"wisp update\" fetches the Wisp's own CLI when they are not.",
			Example: "wisp version",
			run:     runVersion,
		},
		{
			Path: "update", MaxArgs: 0,
			Summary: "Replace this CLI with the Wisp's own",
			About: "Downloads the CLI for this platform from the Wisp it talks to and puts it in place of\n" +
				"this one, in one step: when the download fails, this CLI stays as it was.",
			Example: "wisp update\nwisp --profile lab update",
			run:     runUpdate,
		},
		{
			Path: "help", Usage: "[<command>]", MaxArgs: 2,
			Summary: "Print the commands, or one command in full",
			About:   "With no argument, lists every command. With a command, prints it in full: its\narguments, its flags and an example. \"wisp <command> --help\" does the same.",
			Example: "wisp help containers logs",
			run:     runHelp,
		},
		{
			Path: "overview", MaxArgs: 0, Section: "host",
			Summary: "Map the whole host: every container and VM, with its address",
			About: "Where to start: one call that prints the Wisp's version and name, its host (address,\n" +
				"uptime, kernel, libvirt and QEMU), the host's bridges and the certificate's domain (every\n" +
				"Caddy site is under it), then every container and every VM, each with its state and the\n" +
				"address it answers at. A container has its own address on the LAN while it runs, and\n" +
				"<name>.local with Local DNS on. A container that is not running has no address: its\n" +
				"last one shows as old, as another machine may hold it now. A VM's address and name are\n" +
				"its guest's, which only a guest with the QEMU guest agent tells. \"wisp containers show\"\n" +
				"and \"wisp vms show\" print one in full.",
			Flags:   []flagDef{jsonFlag},
			Example: "wisp overview\nwisp overview --json",
			run:     runOverview,
		},
		{
			Path: "containers list", MaxArgs: 0,
			Summary: "List the containers",
			About:   "Lists every container: its name, its state, its image, and whether an image update is\navailable or a restart is pending or scheduled.",
			Flags:   []flagDef{jsonFlag},
			Example: "wisp containers list",
			run:     runContainersList,
		},
		{
			Path: "containers show", Usage: "<name>", MinArgs: 1, MaxArgs: 1,
			Summary: "Print everything about a container",
			About: "Prints a container's state, its settings, its env, its mounts, its devices and mDNS\n" +
				"services and, for an app container, the app's config. A secret env value, a secret file\n" +
				"and an app's secret fields are masked, as the API sends them.",
			Flags:   []flagDef{jsonFlag},
			Example: "wisp containers show web",
			run:     runContainersShow,
		},
		{
			Path: "containers create", Usage: "<name>", MinArgs: 1, MaxArgs: 1, TakesCommand: true,
			Summary: "Create a container, set it up and start it",
			About: "Creates a container on the Wisp's default bridge from --image, with the settings given,\n" +
				"and starts it: one job on the Wisp. The image is pulled, unless the Wisp holds one by\n" +
				"that name already (an image \"wisp images push\" uploaded is under localhost/). The\n" +
				"command prints the job's progress on standard error and ends when the job does, with\n" +
				"the container as \"wisp containers show\" prints it. When a setting, a mount or the\n" +
				"start fails, the container exists, stopped, and the error says so.\n\n" +
				"The mounts are kept on this host, under the container's own files, and start empty:\n" +
				"\"wisp containers upload\" fills them. Their names are what \"wisp containers upload\"\n" +
				"and \"wisp containers show\" call them.\n\n" +
				"The container has its own address on the LAN, by DHCP, and <name>.local unless\n" +
				"--local-dns off; there is no port mapping. Without --restart-policy it is\n" +
				"unless-stopped. --no-start leaves it stopped, for files to be uploaded first (\"wisp\n" +
				"containers upload\"); \"wisp containers start\" then starts it. An interrupt (Ctrl-C) ends\n" +
				"the wait, never the job.",
			Flags: []flagDef{
				imageFlag, envFlag, secretEnvFlag, mountFlag, fileMountFlag, tmpfsFlag, cpuFlag, memoryFlag, restartFlag,
				autostartFlag, backupFlag, localDNSFlag, noCommandFlag,
				{Name: "no-start", Usage: "Leave the container defined and stopped."},
				noWaitFlag, jobJSONFlag,
			},
			Example: "wisp containers create web --image nginx:1.27 --env MODE=prod --secret-env API_KEY=s3cret --memory 256\n" +
				"wisp containers create worker --image ghcr.io/me/worker:v3 --cpu 1 -- worker --queue jobs\n" +
				"wisp containers create site --image nginx:1.27 --mount site:/usr/share/nginx/html:ro --tmpfs cache:/var/cache/nginx:128 --no-start",
			run: runContainersCreate,
		},
		{
			Path: "containers set", Usage: "<name>", MinArgs: 1, MaxArgs: 1, TakesCommand: true,
			Summary: "Change a container's settings",
			About: "Changes the settings given and leaves the rest as they are; \"wisp containers show\"\n" +
				"prints them after. A change a running container cannot take (the image, the env, the\n" +
				"command, the limits) waits for its restart, and the container shows a restart pending;\n" +
				"the restart policy, autostart, the backup and Local DNS apply at once. A setting the\n" +
				"token may not change is the Wisp's refusal.\n\n" +
				"--env sets a variable and keeps the others; --secret-env sets one stored write-only;\n" +
				"--unset-env removes one. --image points the container at another image for its next\n" +
				"start, which pulls it when the Wisp does not hold it; \"wisp containers update\n" +
				"--image\" pulls it and restarts at once.\n\n" +
				"--mount, --file-mount and --tmpfs add a mount; one whose name or path the container\n" +
				"has already is the Wisp's refusal. set never removes or changes a mount. The settings\n" +
				"and env go as one request, then each mount as one: the first that fails ends the\n" +
				"command, which says what was saved before it.\n\n" +
				"--app-config changes an app container's config (a Caddy's sites): the JSON object of\n" +
				"the fields to change, each replacing that field; \"wisp containers show\" prints the\n" +
				"config. It goes alone, as the Wisp saves an app's config with no other setting; an\n" +
				"app container's env and mounts come from its config. A field the token may not write\n" +
				"is the Wisp's refusal.",
			Flags: []flagDef{
				imageFlag, envFlag, secretEnvFlag, unsetEnvFlag, mountFlag, fileMountFlag, tmpfsFlag, cpuFlag, memoryFlag,
				restartFlag, autostartFlag, backupFlag, localDNSFlag, noCommandFlag, appConfigFlag,
			},
			Example: "wisp containers set web --env MODE=staging --unset-env DEBUG --memory none\n" +
				"wisp containers set worker -- worker --queue jobs --verbose\n" +
				"wisp containers set worker --no-command\n" +
				"wisp containers set web --mount data:/data --file-mount conf:/etc/app.conf:ro:secret\n" +
				"wisp containers set caddy --app-config sites.json   # {\"hosts\": [{\"subdomain\": \"app\", \"target\": \"web.local:8080\"}]}",
			run: runContainersSet,
		},
		{
			Path: "containers update", Usage: "<name>", MinArgs: 1, MaxArgs: 1,
			Summary: "Pull a container's image again and restart it",
			About: "Pulls the container's image again, or with --image the image given, points the\n" +
				"container at it and restarts it if it runs: one job on the Wisp, which holds the\n" +
				"container from the pull to the restart. A stopped container takes the image at its\n" +
				"next start. An image under localhost/ (one \"wisp images push\" uploaded) is not pulled:\n" +
				"the Wisp's own is used. The command prints the job's progress on standard error and\n" +
				"ends when it does. An interrupt (Ctrl-C) ends the wait, never the job.",
			Flags: []flagDef{
				{Name: "image", Value: "<ref>", Usage: "The image to move the container to, in place of pulling its own again."},
				noWaitFlag, jobJSONFlag,
			},
			Example: "wisp containers update web\nwisp containers update web --image nginx:1.29",
			run:     runContainersUpdate,
		},
		{
			Path: "containers start", Usage: "<name>", MinArgs: 1, MaxArgs: 1,
			Summary: "Start a stopped container",
			About: "Starts the container, a job on the Wisp: the command prints its progress on standard\n" +
				"error and ends when it does. A container already running, or busy with another\n" +
				"command, is the Wisp's refusal. An interrupt (Ctrl-C) ends the wait, never the job.",
			Flags:   []flagDef{noWaitFlag, jobJSONFlag},
			Example: "wisp containers start web",
			run:     lifecycleCommand("start", "Started"),
		},
		{
			Path: "containers stop", Usage: "<name>", MinArgs: 1, MaxArgs: 1,
			Summary: "Stop a running container",
			About: "Stops the container, a job on the Wisp: SIGTERM, then SIGKILL after its grace period. On\n" +
				"a stopped container whose restart policy has a restart scheduled, it cancels that\n" +
				"restart. The command prints the job's progress on standard error and ends when it\n" +
				"does. A container not running, or busy with another command, is the Wisp's refusal.\n" +
				"An interrupt (Ctrl-C) ends the wait, never the job.",
			Flags:   []flagDef{noWaitFlag, jobJSONFlag},
			Example: "wisp containers stop web",
			run:     lifecycleCommand("stop", "Stopped"),
		},
		{
			Path: "containers restart", Usage: "<name>", MinArgs: 1, MaxArgs: 1,
			Summary: "Restart a container",
			About: "Stops the container and starts it again, a job on the Wisp: the start applies what\n" +
				"waits for a restart (a changed image, env, command or mount). The command prints the\n" +
				"job's progress on standard error and ends when it does. A container busy with another\n" +
				"command is the Wisp's refusal. An interrupt (Ctrl-C) ends the wait, never the job.",
			Flags:   []flagDef{noWaitFlag, jobJSONFlag},
			Example: "wisp containers restart web",
			run:     lifecycleCommand("restart", "Restarted"),
		},
		{
			Path: "containers logs", Usage: "<name>", MinArgs: 1, MaxArgs: 1,
			Summary: "Print a container's log",
			About: "Prints the last lines of the newest run (the one running, or else the last one), then\n" +
				"ends. Each start of the container is a run; the Wisp keeps the last 500 lines of each\n" +
				"of the newest 10 runs.",
			Flags: []flagDef{
				{Name: "lines", Value: "<n>", Usage: "How many of the last lines to print (default 100; at most the 500 the Wisp sends)."},
				{Name: "run", Value: "<id>", Usage: "The run to print, by its id, instead of the newest."},
				{Name: "follow", Usage: "Keep printing new lines as they come, until interrupted (Ctrl-C)."},
			},
			Example: "wisp containers logs web --lines 20\nwisp containers logs web --follow",
			run:     runContainersLogs,
		},
		{
			Path: "containers upload", Usage: "<name> <mount> <path>", MinArgs: 3, MaxArgs: 3,
			Summary: "Send a file or a folder to a container's mount",
			About: "Sends what <path> is to the mount named <mount>:\n" +
				"  - a file to a file mount, whose content it replaces;\n" +
				"  - a folder to a folder mount, zipped by the CLI as it is sent: the mount's content\n" +
				"    is replaced by the folder's, nested folders and empty ones included, and what the\n" +
				"    mount held before is gone;\n" +
				"  - a zip file to a folder mount, which the Wisp extracts into it, in place of its\n" +
				"    content.\n" +
				"The CLI reads the container to tell a folder mount from a file mount. A folder's\n" +
				"extract is a job on the Wisp: the command prints its progress on standard error and\n" +
				"ends when it does. A mount the token may not write, or the container busy with\n" +
				"another command, is the Wisp's refusal. A secret file mount takes a file too, and no\n" +
				"command reads it back. In a folder, a symbolic link to a file is sent as that file;\n" +
				"a link to a folder, or anything that is not a file or a folder, ends the command\n" +
				"before anything is sent, and so does an empty folder: there is nothing to send.",
			Flags: []flagDef{
				{Name: "no-wait", Usage: "For a folder or a zip: print the extract's job id and end once the upload is sent."},
				{Name: "json", Usage: "Print the API's JSON instead of text, unchanged: the extract job's result, or with --no-wait its ack. A file's upload answers none."},
			},
			Example: "wisp containers upload site site ./dist\nwisp containers upload web conf ./app.conf\nwisp containers upload site site ./site.zip",
			run:     runContainersUpload,
		},
		{
			Path: "containers usage", Usage: "<name>", MinArgs: 1, MaxArgs: 1,
			Summary: "Print the size on disk of each of a container's mounts",
			About: "Prints each mount of the container with its kind, its path in the container and the\n" +
				"size of its data on this host's disk, measured now: a large folder can take seconds. A\n" +
				"memory folder (--tmpfs) holds nothing on disk. A size the Wisp could not finish, for\n" +
				"entries it could not read or a walk that ran out of time, reads as \"at least\".",
			Flags:   []flagDef{jsonFlag},
			Example: "wisp containers usage web",
			run:     runContainersUsage,
		},
		{
			Path: "images list", MaxArgs: 0,
			Summary: "List the container images",
			About:   "Lists the images the Wisp's containers run from: name, size, when it was last updated,\nand digest. An uploaded image's name is under localhost/.",
			Flags:   []flagDef{jsonFlag},
			Example: "wisp images list",
			run:     runImagesList,
		},
		{
			Path: "images push", Usage: "<archive>", MinArgs: 1, MaxArgs: 1,
			Summary: "Upload an image archive to the Wisp",
			About: "Uploads an image archive, the tar \"docker save\" or \"podman save\" writes, from a file\n" +
				"or, with -, from standard input, and waits for the Wisp to import it (a job, whose\n" +
				"progress the command prints on standard error). It then prints the name each image is\n" +
				"stored under, with localhost/ as its registry: give that name to \"wisp containers\n" +
				"create --image\". No registry is needed, and the Wisp never pulls a localhost/ image:\n" +
				"pushing the same name again replaces it, and \"wisp containers update\" or a restart\n" +
				"moves a container to it. An archive the host cannot run (another architecture) is\n" +
				"the import's error.",
			Flags:   []flagDef{{Name: "no-wait", Usage: "Print the import's job id and end once the archive is sent."}, jobJSONFlag},
			Example: "wisp images push ./myapp.tar\ndocker save myapp:v1 | wisp images push -",
			run:     runImagesPush,
		},
		{
			Path: "images check", MaxArgs: 0,
			Summary: "Check every image for a newer one",
			About: "Checks every image the Wisp holds for a newer one at its registry, as one job: the\n" +
				"check Wisp runs every hour by itself, run now, and joined when one already runs. An\n" +
				"image under localhost/ (one \"wisp images push\" uploaded) has no registry and is passed.\n" +
				"The command prints the job's progress on standard error and ends when it does, with\n" +
				"how many images were checked, how many have a newer one and how many containers run an\n" +
				"older one; \"wisp overview\" then shows which. It changes no container: \"wisp\n" +
				"containers update\" moves one to the newer image. An interrupt (Ctrl-C) ends the wait,\n" +
				"never the job.",
			Flags:   []flagDef{noWaitFlag, jobJSONFlag},
			Example: "wisp images check",
			run:     runImagesCheck,
		},
		{
			Path: "runners list", MaxArgs: 0,
			Summary: "List the runners",
			About: "Lists every runner: its name, its image, how many of its runs are on, and its last run\n" +
				"with how it ended. A runner is an image run on demand, to its end, any number of\n" +
				"times: each start is a run, with a fresh root filesystem, its own address and a log.",
			Flags:   []flagDef{jsonFlag},
			Example: "wisp runners list",
			run:     runRunnersList,
		},
		{
			Path: "runners show", Usage: "<name> [<run>]", MinArgs: 1, MaxArgs: 2,
			Summary: "Print a runner with its runs, or one run's record",
			About: "With a runner's name, prints its settings, its env (a secret value masked), its folders\n" +
				"and every run the Wisp holds of it, newest first. With a run's name too, prints that\n" +
				"run's record: its state and how it ended (its exit code, or the error of a start that\n" +
				"failed), its times, the image and digest it started from, the settings it ran with, its\n" +
				"address, what it used, and its log's size.",
			Flags:   []flagDef{jsonFlag},
			Example: "wisp runners show build\nwisp runners show build brave-otter",
			run:     runRunnersShow,
		},
		{
			Path: "runners create", Usage: "<name>", MinArgs: 1, MaxArgs: 1, TakesCommand: true,
			Summary: "Create a runner",
			About: "Creates a runner from --image with the settings given, on the Wisp's default bridge:\n" +
				"one job, which pulls the image unless the Wisp holds one by that name already (an image\n" +
				"\"wisp images push\" uploaded is under localhost/). The command prints the job's progress\n" +
				"on standard error and ends when the job does, with the runner as \"wisp runners show\"\n" +
				"prints it. Nothing runs until \"wisp runners run\" starts a run.\n\n" +
				"Each run gets its own copy of every --folder, empty or filled by its start; a folder\n" +
				"marked keep stays with the run when it ends, and is its output. An interrupt (Ctrl-C)\n" +
				"ends the wait, never the job.",
			Flags: []flagDef{
				imageFlag, envFlag, secretEnvFlag, cpuFlag, memoryFlag, runnerFolderFlag, keepRunsFlag, stopGraceFlag,
				noWaitFlag, jobJSONFlag,
			},
			Example: "wisp runners create hello --image busybox:1.37 -- sh -c 'echo hi; exit 3'\n" +
				"wisp runners create build --image localhost/build:12 --folder spec:/spec --folder output:/output:keep --keep-runs 50",
			run: runRunnersCreate,
		},
		{
			Path: "runners set", Usage: "<name>", MinArgs: 1, MaxArgs: 1, TakesCommand: true,
			Summary: "Change a runner's settings",
			About: "Changes the settings given and leaves the rest, in one request. The next run starts with\n" +
				"them; a run that is on keeps the settings it started with. A --folder whose name the\n" +
				"runner has replaces that folder; --unset-folder removes one. The image changes with\n" +
				"\"wisp runners update\", which pulls it.",
			Flags: []flagDef{
				envFlag, secretEnvFlag, unsetEnvFlag, cpuFlag, memoryFlag, noCommandFlag, runnerFolderFlag,
				{Name: "unset-folder", Value: "<name>", Repeat: true, Usage: "Removes a folder. May be repeated."},
				keepRunsFlag, stopGraceFlag,
			},
			Example: "wisp runners set build --keep-runs 50 --memory 2048\nwisp runners set build --folder cache:/cache:keep --unset-folder spec",
			run:     runRunnersSet,
		},
		{
			Path: "runners update", Usage: "<name>", MinArgs: 1, MaxArgs: 1,
			Summary: "Pull a runner's image again",
			About: "Pulls the runner's image again, or with --image moves the runner to the image given, as\n" +
				"one job; a localhost/ image is never pulled. The next run starts from it, and its record\n" +
				"carries the new digest; a run that is on keeps the image it started from.",
			Flags: []flagDef{
				{Name: "image", Value: "<ref>", Usage: "The image to move the runner to, in place of pulling its own again."},
				noWaitFlag, jobJSONFlag,
			},
			Example: "wisp runners update build\nwisp runners update build --image localhost/build:13",
			run:     runRunnersUpdate,
		},
		{
			Path: "runners run", Usage: "<name>", MinArgs: 1, MaxArgs: 1,
			Summary: "Start a run of a runner",
			About: "Starts a run and prints its name, a two-word name the Wisp picks (brave-otter), once\n" +
				"the Wisp has named it: a run can last hours. \"wisp runners show <name> <run>\" then\n" +
				"tells its state, its address and how it ended. The run's process sees the runner's env\n" +
				"with each --env over it; --label is a line of text kept with the run, which the process\n" +
				"does not see.\n\n" +
				"Each --folder fills one of the runner's folders, from a folder here or from a .tar.gz of\n" +
				"the folder's content (its entries are what is in the folder: src/main.c, never\n" +
				"spec/src/main.c). Each --file puts one file at a path in a folder. What is sent is\n" +
				"unpacked in the order the flags are given, so a --file after its folder's --folder\n" +
				"replaces the archive's file. The Wisp checks all of it before it names the run: a start\n" +
				"it refuses makes no run.\n\n" +
				"--wait ends when the run does and prints its record; --follow also prints its log as it\n" +
				"comes. With either, the exit code is 0 only for a run that exited with 0, and an\n" +
				"interrupt (Ctrl-C) ends the wait, never the run.",
			Flags: []flagDef{
				{Name: "folder", Value: "<name>=<path>", Repeat: true, Usage: "Fills the runner's folder <name>. A <path> that is a folder on this machine is archived as it is sent, its modes, links and empty folders kept; one that is a file is a .tar.gz of the folder's content made beforehand; - reads that .tar.gz from standard input. May be repeated."},
				{Name: "file", Value: "<folder>/<path>=<file>", Repeat: true, Usage: "Puts one file at <path> in the runner's folder <folder>, as it is, the folders on the way made; - as the <file> reads standard input, which one flag of a command can do. May be repeated."},
				{Name: "label", Value: "<text>", Usage: "A line of text kept with the run, at most 200 characters."},
				{Name: "env", Value: "KEY=VALUE", Repeat: true, Usage: "Adds an env variable for this run, over the runner's. Kept in the run's record: a secret belongs in the runner's env. May be repeated."},
				{Name: "wait", Usage: "Wait for the run to end, then print its record."},
				{Name: "follow", Usage: "Print the run's log as it comes, then its record once it ends."},
				{Name: "json", Usage: "Print the API's JSON instead of text, unchanged: { name }, or the run's record with --wait or --follow (the log then goes to standard error)."},
			},
			Example: "wisp runners run build --label 'nightly' --env MODE=fast --folder spec=./spec\n" +
				"wisp runners run build --folder spec=./spec.tar.gz --folder cache=./cache\nwisp runners run bench --folder seed=seed.tar.gz --file spec/run.json=./run.json\nwisp runners run hello --follow",
			run: runRunnersRun,
		},
		{
			Path: "runners logs", Usage: "<name> <run>", MinArgs: 2, MaxArgs: 2,
			Summary: "Print a run's log",
			About: "Prints the last lines of the run's log, then ends; --follow keeps printing its lines as\n" +
				"they come and ends when the run does. The Wisp keeps a run's log whole for as long as\n" +
				"it keeps the run, and sends its last 500 lines here.",
			Flags: []flagDef{
				{Name: "lines", Value: "<n>", Usage: "How many of the last lines to print (default 100; at most the 500 the Wisp sends)."},
				{Name: "follow", Usage: "Keep printing new lines as they come, until the run ends."},
			},
			Example: "wisp runners logs build brave-otter --lines 20\nwisp runners logs build brave-otter --follow",
			run:     runRunnersLogs,
		},
		{
			Path: "runners stop", Usage: "<name> <run>", MinArgs: 2, MaxArgs: 2,
			Summary: "Stop a run, or kill it",
			About: "Asks the run to stop and ends at once: the run gets SIGTERM, then SIGKILL once the\n" +
				"runner's stop grace has passed if it is still on. --kill sends SIGKILL now, also to a run\n" +
				"a stop is waiting on. The run's record says when it has ended, and how.",
			Flags: []flagDef{
				{Name: "kill", Usage: "Kill the run now, with SIGKILL."},
			},
			Example: "wisp runners stop build brave-otter\nwisp runners stop build brave-otter --kill",
			run:     runRunnersStop,
		},
		{
			Path: "runners output", Usage: "<name> <run> <folder>[/<path>]", MinArgs: 3, MaxArgs: 3,
			Summary: "Save a kept folder of a run, or one file of it",
			About: "Saves one kept folder of a run that has ended, as <runner>-<run>-<folder>.tar.gz in the\n" +
				"current folder, or as the file --to names; --to - writes it to standard output. The\n" +
				"archive holds the folder's content, which \"runners run --folder\" takes, so it can start\n" +
				"another run. The Wisp records when the folder was fetched, and keeps it until the run is\n" +
				"removed.\n\n" +
				"With a path, saves that one file of the folder, under its own name.",
			Flags: []flagDef{
				{Name: "to", Value: "<file>", Usage: "Where to save it, or - for standard output."},
			},
			Example: "wisp runners output build brave-otter output\nwisp runners output build brave-otter output --to - | tar tz\nwisp runners output bench brave-otter record/run.json --to -",
			run:     runRunnersOutput,
		},
		{
			Path: "vms list", MaxArgs: 0,
			Summary: "List the VMs",
			About: "Lists every VM: its name, its state, its vCPUs, its memory and its profile (what it was\n" +
				"made as: linux, windows-11 or other), and whether it waits for a restart: a saved\n" +
				"change, or a QEMU updated since it started.",
			Flags:   []flagDef{jsonFlag},
			Example: "wisp vms list",
			run:     runVMsList,
		},
		{
			Path: "vms show", Usage: "<name>", MinArgs: 1, MaxArgs: 1,
			Summary: "Print everything about a VM",
			About: "Prints a VM's state and, while it runs, how long it has been up and its guest's name and\n" +
				"address, which only a guest with the QEMU guest agent tells (they may be 30 s old); then\n" +
				"its settings: profile, CPU, memory, firmware, machine, boot order, autostart, each disk\n" +
				"with its size and each network card with its bridge and MAC.",
			Flags:   []flagDef{jsonFlag},
			Example: "wisp vms show ubuntu",
			run:     runVMsShow,
		},
		{
			Path: "vms start", Usage: "<name>", MinArgs: 1, MaxArgs: 1,
			Summary: "Start a stopped VM",
			About: "Starts the VM, a job on the Wisp: the command prints its progress on standard error and\n" +
				"ends once QEMU runs; the guest then boots on its own (\"wisp vms show\" tells its\n" +
				"address once its guest agent answers). A VM already running, or busy with another\n" +
				"command, is the Wisp's refusal. An interrupt (Ctrl-C) ends the wait, never the job.",
			Flags:   []flagDef{noWaitFlag, jobJSONFlag},
			Example: "wisp vms start ubuntu",
			run:     runVMsStart,
		},
		{
			Path: "vms stop", Usage: "<name>", MinArgs: 1, MaxArgs: 1,
			Summary: "Stop a running VM",
			About: "Asks the guest to shut down, a job on the Wisp that ends when the VM is off; a guest that\n" +
				"is not off after 5 minutes fails the job (VM_STOP_TIMEOUT) and is left running. A stop\n" +
				"while another stop of the VM waits follows that one. --force powers the VM off at once,\n" +
				"as pulling its plug: the guest loses what it has not written, and a stop that waits ends\n" +
				"with it. The command prints the job's progress on standard error. A VM not running, or\n" +
				"busy with another command, is the Wisp's refusal. An interrupt (Ctrl-C) ends the wait,\n" +
				"never the job.",
			Flags:   []flagDef{{Name: "force", Usage: "Power the VM off at once instead of asking its guest."}, noWaitFlag, jobJSONFlag},
			Example: "wisp vms stop ubuntu\nwisp vms stop ubuntu --force",
			run:     runVMsStop,
		},
		{
			Path: "vms restart", Usage: "<name>", MinArgs: 1, MaxArgs: 1,
			Summary: "Ask a running VM's guest to restart",
			About: "Asks the guest to restart, and ends at once: nothing tells when a guest is back up\n" +
				"(\"wisp vms show\" tells its state and address). The guest keeps the running settings:\n" +
				"a saved change waits for a stop and a start. A VM not running, or busy with another\n" +
				"command, is the Wisp's refusal.",
			Example: "wisp vms restart ubuntu",
			run:     runVMsRestart,
		},
		{
			Path: "host stats", MaxArgs: 0,
			Summary: "Print one sample of the host's live figures",
			About: "Prints the host's figures once, then ends: CPU use (per core too) and load, the CPU's\n" +
				"temperature and power draw, memory and swap, disk and network rates, how many VMs and\n" +
				"containers run, pending OS updates, whether a reboot is required, and Wisp's own\n" +
				"update. Then each temperature sensor. A figure the host has no sensor for reads as\n" +
				"none. CPU use, power and the rates are measured for this print, over a quarter of a\n" +
				"second. The host is read, never changed, from the CLI.",
			Flags:   []flagDef{jsonFlag},
			Example: "wisp host stats",
			run:     runHostStats,
		},
		{
			Path: "host hardware", MaxArgs: 0,
			Summary: "Print the host's hardware",
			About: "Prints the host's hardware: the CPU, the board, system and BIOS, the memory modules,\n" +
				"the disks with their health (SMART), the GPUs (its PCI display controllers) and every\n" +
				"PCI device. A part the host has none of reads as none. Reading every disk's health can\n" +
				"take seconds. The host is read, never changed, from the CLI.",
			Flags:   []flagDef{jsonFlag},
			Example: "wisp host hardware",
			run:     runHostHardware,
		},
		{
			Path: "jobs list", MaxArgs: 0,
			Summary: "List the background jobs",
			About:   "Lists the Wisp's background jobs, newest first: running ones, and those that ended in\nthe last 5 minutes. Each has an id for \"wisp jobs wait\".",
			Flags:   []flagDef{jsonFlag},
			Example: "wisp jobs list",
			run:     runJobsList,
		},
		{
			Path: "jobs wait", Usage: "<id>", MinArgs: 1, MaxArgs: 1,
			Summary: "Wait for a job, printing its progress",
			About: "Prints a job's progress as it comes (on standard error), and ends when the job does:\n" +
				"with its result (exit 0), or with its error (exit 1). A job that ended is answered at\n" +
				"once, for 5 minutes after its end. An interrupt (Ctrl-C) ends the wait, never the job.",
			Flags:   []flagDef{jsonFlag},
			Example: "wisp jobs wait 3f2c9a1e-…",
			run:     runJobsWait,
		},
	}
}
