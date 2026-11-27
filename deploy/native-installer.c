#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
#include "installer-payload.h"

int main(int argc, char **argv) {
    char *bundle = realpath("/proc/self/exe", NULL);
    char **arguments = calloc((size_t)argc + 6, sizeof(char *));
    if (bundle == NULL || arguments == NULL) {
        perror("Cannot resolve installer");
        return 1;
    }

    arguments[0] = "sh";
    arguments[1] = "-c";
    arguments[2] = INSTALL_SCRIPT;
    arguments[3] = bundle;
    arguments[4] = PAYLOAD_SIZE;
    arguments[5] = PAYLOAD_ID;
    for (int i = 1; i < argc; ++i) {
        arguments[i + 5] = argv[i];
    }
    execv("/bin/sh", arguments);
    perror("Cannot launch installer");
    return 1;
}
