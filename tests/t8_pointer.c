#include <stdio.h>

int main() {
    int x = 10;
    int *p = &x;
    printf("x = %d, *p = %d\n", x, *p);
    *p = 20;
    printf("x = %d, *p = %d\n", x, *p);
    return 0;
}